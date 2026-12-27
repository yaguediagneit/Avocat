import "server-only";
import { PrismaClient, Prisma } from "@prisma/client";
import { RoleInfo } from "./rbac";
import {
  gedFolders, gedFolderMap, gedDescendantIds, gedBreadcrumb, gedFolderOptions,
  gedAccessRules, gedShares, gedFolderLevels, gedFolderOrAncestorLocked,
  gedCanManageAccess, gedStats, gedSeedDefaults, gedPurgeJournal, gedLog,
  gedCanWrite, gedCanDelete, GED_PREVIEWABLE, GedFolderRow,
} from "./ged";

export interface GedUserLite {
  id: string;
  nom: string;
  roleNom: string;
  estAdmin: boolean;
  actif: boolean;
  estCreateur: boolean;
}

export interface GedFileVersionDto {
  id: string;
  versionNumero: number;
  nomOriginal: string;
  taille: number;
  note: string | null;
  createdAt: string;
  auteur: string;
}

export interface GedFileDto {
  id: string;
  nomOriginal: string;
  nomAffichage: string;
  description: string | null;
  dossierId: string;
  dossierNom: string;
  themeId: string | null;
  themeNom: string | null;
  themeCouleur: string | null;
  taille: number;
  extension: string;
  preview: boolean;
  versionCourante: number;
  createdAt: string;
  auteur: string;
  labels: { id: string; nom: string; couleur: string }[];
  versions: GedFileVersionDto[];
  canWF: boolean;
  locked: boolean;
}

export interface GedDataParams {
  view?: string;
  dossier?: string;
  page?: string;
  sort?: string;
  s?: string;
  q?: string;
  from?: string;
  to?: string;
  fdossier?: string;
  sub?: string;
  theme?: string;
  labels?: string[];
  user?: string;
  statut?: string;
}

export interface GedActorCtx {
  userId: string;
  roleInfo: RoleInfo;
  tenantId?: string;
  ip?: string | null;
  userAgent?: string | null;
}

const PER_PAGE = 20;

function fmtUser(prenom: string, nom: string): string {
  return `${prenom} ${nom}`.trim();
}

/** Journalise une consultation de dossier (throttle 5 min, comme le PHP). */
async function logDossierConsult(
  prisma: PrismaClient, ctx: GedActorCtx, folderId: string, nom: string
): Promise<void> {
  const last = await prisma.gedJournal.findFirst({
    where: { userId: ctx.userId, action: "dossier_consulte", objetType: "dossier", objetId: folderId },
    orderBy: { id: "desc" },
    select: { createdAt: true },
  });
  if (last && Date.now() - last.createdAt.getTime() < 300_000) return;
  await gedLog(prisma, "dossier_consulte", "dossier", folderId, nom, null, ctx);
}

/**
 * Assemble toutes les données de la page GED (port de la section données
 * d'admin/ged/index.php). Utilisé par la page serveur (rendu initial) et
 * par GET /api/ged/data (navigation côté client).
 */
export async function getGedData(
  prisma: PrismaClient,
  ctx: GedActorCtx,
  p: GedDataParams
) {
  const { userId, roleInfo } = ctx;
  const estAdmin = roleInfo.estAdmin;
  const canW = gedCanWrite(roleInfo);
  const canD = gedCanDelete(roleInfo);

  await gedPurgeJournal(prisma);
  await gedSeedDefaults(prisma);

  const view = p.view === "trash" ? "trash" : "";
  const allFolders = await gedFolders(prisma);
  const [rules, shares] = await Promise.all([gedAccessRules(prisma), gedShares(prisma)]);
  const levels = gedFolderLevels(allFolders, userId, estAdmin, canW, rules, shares);

  // Dossiers visibles, avec re-rattachement des orphelins à la racine.
  let folders = allFolders.filter((f) => (levels.get(f.id) || "aucun") !== "aucun");
  const visSet = new Set(folders.map((f) => f.id));
  folders = folders.map((f) =>
    f.parentId && !visSet.has(f.parentId) ? { ...f, parentId: null } : f
  );
  const sharedWithMe = new Set<string>();
  for (const [did, us] of shares) {
    if (us.has(userId) && visSet.has(did)) sharedWithMe.add(did);
  }
  const visIds = folders.map((f) => f.id);
  const editIds = new Set([...levels.entries()].filter(([, l]) => l === "modification").map(([id]) => id));
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const map = gedFolderMap(folders);

  // Utilisateurs du tenant (filtres, auteurs, candidats partage/accès).
  const userRows = await prisma.user.findMany({
    where: { actif: true },
    select: { id: true, prenom: true, nom: true, role: { select: { nom: true, estAdmin: true } } },
    orderBy: [{ prenom: "asc" }, { nom: "asc" }],
  });
  const userName = new Map(userRows.map((u) => [u.id, fmtUser(u.prenom, u.nom)]));
  const users = userRows.map((u) => ({
    id: u.id, nom: fmtUser(u.prenom, u.nom),
    roleNom: u.role?.nom || "", estAdmin: !!u.role?.estAdmin, actif: true,
  }));

  // Statuts enrichis (nom/couleur du GedStatut lié) pour les pilules.
  const statutIds = [...new Set(folders.map((f) => f.statutId).filter(Boolean))] as string[];
  const statutRows = statutIds.length
    ? await prisma.gedStatut.findMany({ where: { id: { in: statutIds } } })
    : [];
  const statutById = new Map(statutRows.map((s) => [s.id, s]));
  const folderDtos = folders.map((f) => {
    const st = f.statutId ? statutById.get(f.statutId) : null;
    return {
      ...f,
      createdAt: f.createdAt.toISOString(),
      deletedAt: f.deletedAt?.toISOString() ?? null,
      statutNom: st?.nom ?? null,
      statutCouleur: st?.couleur ?? null,
      auteur: userName.get(f.createdBy) || "",
    };
  });
  const folderDtoById = new Map(folderDtos.map((f) => [f.id, f]));
  const mapDto = gedFolderMap(folderDtos as unknown as GedFolderRow[]);

  // Filtres
  const flt = {
    q: (p.q || "").trim(),
    from: /^\d{4}-\d{2}-\d{2}$/.test(p.from || "") ? p.from! : "",
    to: /^\d{4}-\d{2}-\d{2}$/.test(p.to || "") ? p.to! : "",
    dossier: p.fdossier || "",
    sub: p.sub !== undefined ? p.sub !== "0" && p.sub !== "false" : true,
    theme: p.theme || "",
    labels: (p.labels || []).filter(Boolean),
    user: p.user || "",
    statut: ["en_cours", "complet"].includes(p.statut || "") ? p.statut! : "",
  };
  const cur = p.dossier && folderById.has(p.dossier) ? p.dossier : "";
  // `s` marque la recherche multicritère (formulaire de filtres), `q` seule
  // vient de la barre de recherche rapide.
  const isSearch = p.s !== undefined || flt.q !== "";
  const mode: "trash" | "search" | "folder" | "home" =
    view === "trash" ? "trash" : isSearch ? "search" : cur ? "folder" : "home";

  if (mode === "folder" && cur) {
    const cf = folderById.get(cur)!;
    await logDossierConsult(prisma, ctx, cur, cf.nom);
  }

  const trail = cur ? gedBreadcrumb(cur, folders) : [];
  const trailIds = trail.map((f) => f.id);

  // ── Fichiers ──
  const sort = ["date", "nom", "taille"].includes(p.sort || "") ? p.sort! : "date";
  const orderBy: Prisma.GedFichierOrderByWithRelationInput =
    sort === "nom" ? { nomAffichage: "asc" } : sort === "taille" ? { taille: "desc" } : { createdAt: "desc" };

  const fileWhere: Prisma.GedFichierWhereInput[] = [
    { deletedAt: null },
    { dossierId: { in: visIds.length ? visIds : ["none"] } },
    { dossier: { deletedAt: null } },
  ];

  if (mode === "folder") {
    fileWhere.push({ dossierId: cur });
  } else if (mode === "search") {
    if (flt.q) {
      fileWhere.push({
        OR: [
          { nomAffichage: { contains: flt.q, mode: "insensitive" } },
          { nomOriginal: { contains: flt.q, mode: "insensitive" } },
          { description: { contains: flt.q, mode: "insensitive" } },
          { labels: { some: { label: { nom: { contains: flt.q, mode: "insensitive" } } } } },
        ],
      });
    }
    if (flt.from) fileWhere.push({ createdAt: { gte: new Date(flt.from + "T00:00:00") } });
    if (flt.to) fileWhere.push({ createdAt: { lte: new Date(flt.to + "T23:59:59.999") } });
    if (flt.dossier && folderById.has(flt.dossier)) {
      const ids = flt.sub ? gedDescendantIds(flt.dossier, folders) : [flt.dossier];
      fileWhere.push({ dossierId: { in: ids } });
    }
    if (flt.theme) fileWhere.push({ themeId: flt.theme });
    for (const lid of flt.labels) fileWhere.push({ labels: { some: { labelId: lid } } });
    if (flt.user) fileWhere.push({ uploadedBy: flt.user });
    if (flt.statut) fileWhere.push({ dossier: { statut: flt.statut } });
  }

  const where = { AND: fileWhere };
  const pageNo = Math.max(1, parseInt(p.page || "1", 10) || 1);
  const [totalFiles, fileRows] = await Promise.all([
    prisma.gedFichier.count({ where }),
    prisma.gedFichier.findMany({
      where,
      orderBy,
      skip: (pageNo - 1) * PER_PAGE,
      take: PER_PAGE,
      include: {
        dossier: { select: { nom: true, statut: true, verrouille: true } },
        labels: { include: { label: true } },
        versions: {
          orderBy: { versionNumero: "desc" },
          select: { id: true, versionNumero: true, nomOriginal: true, taille: true, note: true, createdAt: true, uploadedBy: true },
        },
      },
    }),
  ]);
  const pages = Math.max(1, Math.ceil(totalFiles / PER_PAGE));
  const page = Math.min(pageNo, pages);

  // Thèmes pour jointure
  const themeIds = [...new Set(fileRows.map((f) => f.themeId).filter(Boolean))] as string[];
  const themeRows = themeIds.length ? await prisma.gedTheme.findMany({ where: { id: { in: themeIds } } }) : [];
  const themeById = new Map(themeRows.map((t) => [t.id, t]));

  // Auteurs des versions : ids supplémentaires
  const authorIds = new Set<string>();
  for (const f of fileRows) {
    authorIds.add(f.uploadedBy);
    for (const v of f.versions) authorIds.add(v.uploadedBy);
  }
  const missingAuthors = [...authorIds].filter((id) => !userName.has(id));
  if (missingAuthors.length) {
    const extra = await prisma.user.findMany({
      where: { id: { in: missingAuthors } },
      select: { id: true, prenom: true, nom: true },
    });
    for (const u of extra) userName.set(u.id, fmtUser(u.prenom, u.nom));
  }

  const fileDtos: GedFileDto[] = fileRows.map((f) => {
    const theme = f.themeId ? themeById.get(f.themeId) : null;
    const level = levels.get(f.dossierId) || "aucun";
    const locked = !estAdmin && gedFolderOrAncestorLocked(f.dossierId, folders, estAdmin);
    return {
      id: f.id,
      nomOriginal: f.nomOriginal,
      nomAffichage: f.nomAffichage,
      description: f.description,
      dossierId: f.dossierId,
      dossierNom: f.dossier.nom,
      themeId: f.themeId,
      themeNom: theme?.nom ?? null,
      themeCouleur: theme?.couleur ?? null,
      taille: f.taille,
      extension: f.extension,
      preview: GED_PREVIEWABLE.includes(f.extension.toLowerCase()),
      versionCourante: f.versionCourante,
      createdAt: f.createdAt.toISOString(),
      auteur: userName.get(f.uploadedBy) || "",
      labels: f.labels.map((fl) => ({ id: fl.label.id, nom: fl.label.nom, couleur: fl.label.couleur })),
      versions: f.versions.map((v) => ({
        id: v.id, versionNumero: v.versionNumero, nomOriginal: v.nomOriginal, taille: v.taille,
        note: v.note, createdAt: v.createdAt.toISOString(), auteur: userName.get(v.uploadedBy) || "",
      })),
      canWF: canW && level === "modification",
      locked,
    };
  });

  // Compteurs de fichiers par dossier
  const fileCounts = new Map<string, number>();
  const counts = await prisma.gedFichier.groupBy({
    by: ["dossierId"], where: { deletedAt: null }, _count: true,
  });
  for (const c of counts) fileCounts.set(c.dossierId, c._count);

  // Totaux récursifs [nb sous-dossiers, nb fichiers]
  const treeTotals = new Map<string, [number, number]>();
  const calcTotals = (id: string): [number, number] => {
    const cached = treeTotals.get(id);
    if (cached) return cached;
    let nd = 0, nf = fileCounts.get(id) || 0;
    for (const c of map.get(id) || []) {
      const [cd, cf] = calcTotals(c.id);
      nd += 1 + cd;
      nf += cf;
    }
    const res: [number, number] = [nd, nf];
    treeTotals.set(id, res);
    return res;
  };
  for (const [pid, list] of map) for (const f of list) calcTotals(f.id);

  const subFolders =
    mode === "folder" ? (map.get(cur) || []) : mode === "home" ? (map.get("") || []) : [];

  // ── Accueil ──
  let home: any = null;
  if (mode === "home") {
    const stats = await gedStats(prisma, visIds);
    const recentRows = await prisma.gedFichier.findMany({
      where: { deletedAt: null, dossierId: { in: visIds.length ? visIds : ["none"] }, dossier: { deletedAt: null } },
      orderBy: { createdAt: "desc" }, take: 6,
      include: { dossier: { select: { nom: true } }, labels: { include: { label: true } } },
    });
    // Dossiers récemment consultés (journal)
    const viewedGrouped = await prisma.gedJournal.groupBy({
      by: ["objetId"],
      where: { userId, action: "dossier_consulte", objetType: "dossier", objetId: { in: visIds } },
      _max: { createdAt: true },
    });
    const viewedIds = viewedGrouped.map((g) => g.objetId!).filter(Boolean);
    const viewedFolders = viewedIds.length
      ? await prisma.gedDossier.findMany({ where: { id: { in: viewedIds }, deletedAt: null } })
      : [];
    const viewedMap = new Map(viewedFolders.map((f) => [f.id, f]));
    const viewed = viewedGrouped
      .map((g) => {
        const f = viewedMap.get(g.objetId!);
        return f ? { id: f.id, nom: f.nom, statut: f.statut, vu: g._max.createdAt!.toISOString() } : null;
      })
      .filter(Boolean)
      .sort((a: any, b: any) => b.vu.localeCompare(a.vu))
      .slice(0, 5);
    // Uploads par mois (12 derniers mois)
    const idList = Prisma.join(visIds.length ? visIds : ["00000000-0000-0000-0000-000000000000"]);
    const byMonthRows = await prisma.$queryRaw<{ m: string; n: bigint }[]>`
      SELECT to_char("createdAt", 'YYYY-MM') AS m, COUNT(*)::bigint AS n
      FROM ged_fichiers
      WHERE "deletedAt" IS NULL AND "dossierId" IN (${idList})
        AND "createdAt" >= date_trunc('month', now()) - interval '11 months'
      GROUP BY m ORDER BY m`;
    const monthsMap = new Map<string, number>();
    for (let i = 11; i >= 0; i--) {
      const d = new Date();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - i);
      monthsMap.set(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, 0);
    }
    for (const r of byMonthRows) monthsMap.set(r.m, Number(r.n));
    // Répartition par thème
    const byThemeRows = await prisma.gedFichier.groupBy({
      by: ["themeId"], where: { deletedAt: null, dossierId: { in: visIds.length ? visIds : ["none"] } }, _count: true,
    });
    const allThemes = await prisma.gedTheme.findMany({ select: { id: true, nom: true, couleur: true } });
    const themeNameById = new Map(allThemes.map((t) => [t.id, t]));
    const byTheme = byThemeRows
      .map((r) => {
        const t = r.themeId ? themeNameById.get(r.themeId) : null;
        return { nom: t?.nom || "Sans thème", couleur: t?.couleur || "#94a3b8", n: r._count };
      })
      .sort((a, b) => b.n - a.n);

    const recentDtos: GedFileDto[] = recentRows.map((f) => {
      const theme = f.themeId ? themeNameById.get(f.themeId) : null;
      return {
        id: f.id, nomOriginal: f.nomOriginal, nomAffichage: f.nomAffichage,
        description: f.description, dossierId: f.dossierId, dossierNom: f.dossier.nom,
        themeId: f.themeId, themeNom: theme?.nom ?? null, themeCouleur: theme?.couleur ?? null,
        taille: f.taille, extension: f.extension, preview: GED_PREVIEWABLE.includes(f.extension.toLowerCase()),
        versionCourante: f.versionCourante, createdAt: f.createdAt.toISOString(),
        auteur: userName.get(f.uploadedBy) || "",
        labels: f.labels.map((fl) => ({ id: fl.label.id, nom: fl.label.nom, couleur: fl.label.couleur })),
        versions: [], canWF: false, locked: false,
      };
    });
    home = { stats, recent: recentDtos, viewed, months: [...monthsMap.entries()], byTheme };
  }

  // ── Corbeille ──
  let trash: { folders: any[]; files: any[] } = { folders: [], files: [] };
  if (mode === "trash") {
    const deletedFolders = await prisma.gedDossier.findMany({
      where: { deletedAt: { not: null } },
      include: { statutLie: true },
      orderBy: { deletedAt: "desc" },
    });
    const deletedIds = new Set(deletedFolders.map((f) => f.id));
    trash.folders = deletedFolders
      .filter((f) => estAdmin || f.createdBy === userId)
      .filter((f) => !f.parentId || !deletedIds.has(f.parentId))
      .map((f) => ({
        id: f.id, nom: f.nom, parentId: f.parentId, statut: f.statut,
        statutNom: f.statutLie?.nom ?? null, statutCouleur: f.statutLie?.couleur ?? null,
        verrouille: f.verrouille, createdBy: f.createdBy,
        deletedAt: f.deletedAt!.toISOString(), deletedBy: f.deletedBy,
        par: userName.get(f.deletedBy || "") || "",
        peutRestaurer: gedCanManageAccess(f as GedFolderRow, userId, estAdmin),
      }));
    const deletedFileRows = await prisma.gedFichier.findMany({
      where: {
        deletedAt: { not: null },
        ...(estAdmin ? {} : { OR: [{ uploadedBy: userId }, { dossierId: { in: visIds } }] }),
      },
      include: { dossier: { select: { nom: true } } },
      orderBy: { deletedAt: "desc" },
    });
    trash.files = deletedFileRows.map((f) => ({
      id: f.id, nomAffichage: f.nomAffichage, extension: f.extension,
      dossierId: f.dossierId, dossierNom: f.dossier.nom,
      deletedAt: f.deletedAt!.toISOString(), deletedBy: f.deletedBy,
      par: userName.get(f.deletedBy || "") || "",
      peutRestaurer: estAdmin || f.uploadedBy === userId || (levels.get(f.dossierId) === "modification"),
    }));
  }

  // ── Dossier courant : partage, accès, options ──
  const curFolder = cur ? folderDtoById.get(cur) || null : null;
  const canWHere = !!(canW && cur && (levels.get(cur) || "") === "modification");
  const curRow = cur ? allFolders.find((f) => f.id === cur) || null : null;
  const canManageAcc = !!(curRow && gedCanManageAccess(curRow, userId, estAdmin));

  let shareRows: any[] = [];
  let shareCandidates: any[] = [];
  if (canWHere && curFolder) {
    const shareMap = shares.get(cur) || new Map<string, string>();
    shareRows = [...shareMap.entries()].map(([uid, sharedBy]) => ({
      userId: uid, sharedBy, nom: userName.get(uid) || "", par: userName.get(sharedBy) || "",
    }));
    const already = new Set(shareRows.map((s) => s.userId));
    shareCandidates = users.filter(
      (u) => u.actif && !u.estAdmin && u.id !== userId && u.id !== curFolder.createdBy && !already.has(u.id)
    );
  }
  let accRows: Record<string, string> = {};
  let accUsers: any[] = [];
  if (canManageAcc && cur) {
    accRows = Object.fromEntries(rules.get(cur) || new Map());
    accUsers = users.filter((u) => !u.estAdmin && u.id !== curFolder!.createdBy);
  }

  const [themes, labels, statuts] = await Promise.all([
    prisma.gedTheme.findMany({ where: { actif: true }, orderBy: { nom: "asc" } }),
    prisma.gedLabel.findMany({ orderBy: { nom: "asc" } }),
    prisma.gedStatut.findMany({ orderBy: { nom: "asc" } }),
  ]);

  const folderOpts = gedFolderOptions(folders);
  const editOpts = gedFolderOptions(folders, null, editIds);

  return {
    mode,
    rights: {
      canW, canD, isAdmin: estAdmin, userId,
      roleLabel: estAdmin ? "Administrateur" : canW ? "Éditeur" : "Lecteur",
      canViewJournal: estAdmin,
    },
    folders: folderDtos,
    levels: Object.fromEntries(levels),
    sharedWithMe: [...sharedWithMe],
    treeTotals: Object.fromEntries([...treeTotals.entries()].map(([k, v]) => [k, { dossiers: v[0], fichiers: v[1] }])),
    cur,
    curFolder,
    trail: trail.map((f) => ({ id: f.id, nom: f.nom })),
    subFolders: subFolders.map((f) => {
      const dto = folderDtoById.get(f.id)!;
      const [n, nf] = treeTotals.get(f.id) || [0, 0];
      return { ...dto, nbSous: n, nbFichiers: nf };
    }),
    fileCounts: Object.fromEntries(fileCounts),
    flt,
    files: fileDtos,
    totalFiles, page, pages,
    sort,
    themes: themes.map((t) => ({ id: t.id, nom: t.nom, couleur: t.couleur })),
    labels: labels.map((l) => ({ id: l.id, nom: l.nom, couleur: l.couleur })),
    statuts: statuts.map((s) => ({ id: s.id, nom: s.nom, couleur: s.couleur, base: s.base })),
    users,
    home,
    trash,
    shareRows, shareCandidates, accRows, accUsers,
    folderOpts, editOpts,
    canWHere, canManageAcc,
    maxSize: 10 * 1024 * 1024,
  };
}
