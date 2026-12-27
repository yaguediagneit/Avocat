import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/api-guard";
import { Prisma } from "@prisma/client";
import {
  gedFolders, gedFolderMap, gedDescendantIds, gedCleanName, gedLog,
  gedCanWrite, gedCanDelete, gedAccessRules, gedShares, gedFolderLevels,
  gedFolderOrAncestorLocked, gedCanManageAccess, gedCopyFile,
  gedCopyFolderRecursive, gedSyncLabels, gedResolveTheme, gedDeleteStored,
  GedFolderRow,
} from "@/lib/ged";
import { revalidatePath } from "next/cache";

function fail(msg: string, status = 400) {
  return NextResponse.json({ ok: false, error: msg }, { status });
}
function ok(msg: string) {
  revalidatePath("/cabinet/ged");
  return NextResponse.json({ ok: true, message: msg });
}

/**
 * POST /api/ged/action — toutes les mutations GED (port d'action.php GESTIMMO).
 * Body JSON : { action, ...champs }
 */
export async function POST(req: NextRequest) {
  const ctx = await guard(req, { resource: "documents", action: "write" });
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient) return fail("Accès interdit", 403);

  const { prisma, userId, roleInfo, tenantId } = ctx;
  const estAdmin = roleInfo.estAdmin;
  const canW = gedCanWrite(roleInfo);
  const canD = gedCanDelete(roleInfo);
  if (!canW) return fail("Droits insuffisants (lecture seule).", 403);

  const actor = {
    userId,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip"),
    userAgent: req.headers.get("user-agent"),
  };

  let body: any;
  try {
    body = await req.json();
  } catch {
    return fail("Corps JSON invalide.");
  }
  const action = String(body.action || "");

  // Contexte dossiers : visibles + niveaux d'accès
  const allFolders = await gedFolders(prisma);
  const [rules, shares] = await Promise.all([gedAccessRules(prisma), gedShares(prisma)]);
  const levels = gedFolderLevels(allFolders, userId, estAdmin, canW, rules, shares);
  const folders = allFolders.filter((f) => (levels.get(f.id) || "aucun") !== "aucun");
  const folderById = new Map(folders.map((f) => [f.id, f]));

  const needEdit = (folderId: string) => {
    if ((levels.get(folderId) || "aucun") !== "modification") {
      throw new GedHttpError("Vous n'avez pas les droits de modification sur ce dossier.", 403);
    }
  };
  const needAdminOrUnlocked = (folderId: string) => {
    if (gedFolderOrAncestorLocked(folderId, allFolders, estAdmin)) {
      throw new GedHttpError("Ce dossier est verrouillé : seul un administrateur peut le modifier.", 403);
    }
  };
  const getFolder = (id: string): GedFolderRow => {
    const f = folderById.get(id);
    if (!f) throw new GedHttpError("Dossier introuvable.", 404);
    return f;
  };
  // « 0 » / vide = racine (les selects envoient "0" pour la racine)
  const normParent = (v: unknown): string | null => {
    const s = String(v ?? "").trim();
    return s && s !== "0" ? s : null;
  };
  const getFile = async (id: string, deleted = false) => {
    const f = await prisma.gedFichier.findFirst({
      where: { id, ...(deleted ? { deletedAt: { not: null } } : { deletedAt: null }) },
    });
    if (!f) throw new GedHttpError("Fichier introuvable.", 404);
    return f;
  };

  try {
    switch (action) {
      // ── Dossiers ──
      case "folder_create": {
        const nom = gedCleanName(String(body.nom || ""));
        const parent = normParent(body.parent_id);
        if (!nom) return fail("Le nom du dossier est obligatoire.");
        if (parent) {
          getFolder(parent);
          needEdit(parent);
          needAdminOrUnlocked(parent);
        }
        const dup = await prisma.gedDossier.findFirst({
          where: { deletedAt: null, nom, parentId: parent || null }, select: { id: true },
        });
        if (dup) return fail("Un dossier portant ce nom existe déjà à cet emplacement.", 409);
        const created = await prisma.gedDossier.create({
          data: { nom, parentId: parent || null, createdBy: userId },
        });
        await gedLog(prisma, "dossier_cree", "dossier", created.id, nom, parent ? `Parent #${parent}` : null, actor);
        return ok(`Dossier « ${nom} » créé.`);
      }

      case "folder_rename": {
        const id = String(body.id || "");
        const f = getFolder(id);
        needEdit(id);
        needAdminOrUnlocked(id);
        const nom = gedCleanName(String(body.nom || ""));
        if (!nom) return fail("Le nom est obligatoire.");
        await prisma.gedDossier.update({ where: { id }, data: { nom } });
        await gedLog(prisma, "dossier_renomme", "dossier", id, nom, `Ancien nom : ${f.nom}`, actor);
        return ok("Dossier renommé.");
      }

      case "folder_move": {
        const id = String(body.id || "");
        const dest = normParent(body.parent_id);
        const f = getFolder(id);
        needEdit(id);
        needAdminOrUnlocked(id);
        if (dest) {
          getFolder(dest);
          needEdit(dest);
          needAdminOrUnlocked(dest);
          if (gedDescendantIds(id, folders).includes(dest)) {
            return fail("Impossible de déplacer un dossier dans lui-même ou dans l'un de ses sous-dossiers.");
          }
        }
        await prisma.gedDossier.update({ where: { id }, data: { parentId: dest || null } });
        await gedLog(prisma, "dossier_deplace", "dossier", id, f.nom, `Vers ${dest ? "#" + dest : "la racine"}`, actor);
        return ok("Dossier déplacé.");
      }

      case "folder_status": {
        const id = String(body.id || "");
        const f = getFolder(id);
        needEdit(id);
        const raw = String(body.statut || "");
        let statutId: string | null = null;
        let label = raw === "complet" ? "Complet" : "En cours";
        let statut = raw === "complet" ? "complet" : "en_cours";
        const m = raw.match(/^s:(.+)$/);
        if (m) {
          const st = await prisma.gedStatut.findUnique({ where: { id: m[1] } });
          if (!st) return fail("Statut introuvable.", 404);
          statutId = st.id;
          statut = st.base === "complet" ? "complet" : "en_cours";
          label = st.nom;
        }
        const lock = statut === "complet" && body.verrouille ? true : false;
        const curSt = await prisma.gedDossier.findUnique({ where: { id }, select: { statut: true, verrouille: true, statutLie: { select: { nom: true } } } });
        if (curSt?.statut === "complet" && curSt.verrouille && !estAdmin) {
          return fail("Seul un administrateur peut rouvrir un dossier verrouillé.", 403);
        }
        await prisma.gedDossier.update({ where: { id }, data: { statut, statutId, verrouille: lock } });
        const oldLabel = curSt?.statutLie?.nom || curSt?.statut || "";
        await gedLog(prisma, "dossier_statut", "dossier", id, f.nom, `${oldLabel} → ${label}${lock ? " (verrouillé)" : ""}`, actor);
        return ok(`Statut mis à jour : ${label}${lock ? " et verrouillé" : ""}.`);
      }

      case "statut_create": {
        const id = String(body.id || "");
        const f = getFolder(id);
        needEdit(id);
        const nom = gedCleanName(String(body.st_nom || ""), 60);
        if (!nom) return fail("Le nom du statut est obligatoire.");
        if (["en cours", "complet"].includes(nom.toLowerCase()) ||
            await prisma.gedStatut.findUnique({ where: { nom } })) {
          return fail("Ce statut existe déjà.", 409);
        }
        const couleur = /^#[0-9a-fA-F]{6}$/.test(String(body.st_couleur || "")) ? String(body.st_couleur) : "#3b82f6";
        const base = body.st_base === "complet" ? "complet" : "en_cours";
        await prisma.gedStatut.create({ data: { nom, couleur, base } });
        await gedLog(prisma, "dossier_statut", "dossier", id, f.nom, `Nouveau statut créé : ${nom}`, actor);
        return ok(`Statut « ${nom} » ajouté. Sélectionnez-le dans la liste.`);
      }

      case "folder_trash": {
        if (!canD) return fail("Vous n'avez pas le droit de supprimer.", 403);
        const id = String(body.id || "");
        const f = getFolder(id);
        needEdit(id);
        needAdminOrUnlocked(id);
        const nbFiles = await prisma.gedFichier.count({ where: { dossierId: id, deletedAt: null } });
        const nbSub = (gedFolderMap(folders).get(id) || []).length;
        if (nbFiles > 0) return fail(`Suppression impossible : ce dossier contient ${nbFiles} fichier(s). Supprimez d'abord ses fichiers.`, 409);
        if (nbSub > 0) return fail(`Suppression impossible : ce dossier contient ${nbSub} sous-dossier(s). Supprimez-les d'abord.`, 409);
        await prisma.gedDossier.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: userId } });
        await gedLog(prisma, "dossier_supprime", "dossier", id, f.nom, "Dossier vide envoyé à la corbeille", actor);
        return ok("Dossier supprimé (déplacé dans la corbeille).");
      }

      case "folder_restore": {
        const id = String(body.id || "");
        const f = await prisma.gedDossier.findFirst({ where: { id, deletedAt: { not: null } } });
        if (!f) return fail("Dossier introuvable.", 404);
        if (!gedCanManageAccess(f as GedFolderRow, userId, estAdmin)) {
          return fail("Seul le créateur du dossier ou un administrateur peut le restaurer.", 403);
        }
        const all = [...folders, ...(await gedFolders(prisma, true))];
        const ids = gedDescendantIds(id, all);
        if (f.parentId && !(await prisma.gedDossier.findFirst({ where: { id: f.parentId, deletedAt: null }, select: { id: true } }))) {
          await prisma.gedDossier.update({ where: { id }, data: { parentId: null } });
        }
        await prisma.gedDossier.updateMany({ where: { id: { in: ids } }, data: { deletedAt: null, deletedBy: null } });
        await gedLog(prisma, "dossier_restaure", "dossier", id, f.nom, null, actor);
        return ok("Dossier restauré.");
      }

      case "folder_access": {
        const id = String(body.id || "");
        const f = getFolder(id);
        if (!gedCanManageAccess(f, userId, estAdmin)) {
          return fail("Seul le créateur du dossier peut gérer ses accès.", 403);
        }
        const validUsers = await prisma.user.findMany({
          where: { actif: true, id: { not: f.createdBy }, role: { estAdmin: false } },
          select: { id: true },
        });
        const valid = new Set(validUsers.map((u) => u.id));
        const acces = (body.acces || {}) as Record<string, string>;
        const rows: Prisma.GedDossierAccesCreateManyInput[] = [];
        for (const [uid, niv] of Object.entries(acces)) {
          if (!valid.has(uid) || !["aucun", "lecture"].includes(niv)) continue;
          rows.push({ dossierId: id, userId: uid, niveau: niv });
        }
        await prisma.$transaction(async (tx) => {
          await tx.gedDossierAcces.deleteMany({ where: { dossierId: id } });
          if (rows.length) await tx.gedDossierAcces.createMany({ data: rows });
        });
        const n = rows.length;
        await gedLog(prisma, "dossier_acces", "dossier", id, f.nom, `${n} restriction(s) utilisateur`, actor);
        return ok(`Accès du dossier mis à jour (${n} restriction${n > 1 ? "s" : ""}).`);
      }

      case "share_add": {
        const id = String(body.id || "");
        const f = getFolder(id);
        needEdit(id);
        const rawUsers: unknown[] = Array.isArray(body.users) ? body.users : [];
        const ids: string[] = [...new Set(rawUsers.map((u) => String(u)))];
        const validUsers = await prisma.user.findMany({
          where: { actif: true, id: { notIn: [userId, f.createdBy] }, role: { estAdmin: false } },
          select: { id: true },
        });
        const valid = new Set(validUsers.map((u) => u.id));
        let n = 0;
        for (const uid of ids) {
          if (!valid.has(uid)) continue;
          const existing = await prisma.gedPartage.findUnique({
            where: { dossierId_userId: { dossierId: id, userId: uid } }, select: { userId: true },
          });
          if (existing) continue;
          await prisma.gedPartage.create({ data: { dossierId: id, userId: uid, sharedBy: userId } });
          n++;
          await gedLog(prisma, "dossier_partage", "dossier", id, f.nom, `Partagé en lecture seule avec l'utilisateur #${uid}`, actor);
        }
        return ok(n ? `Dossier partagé en lecture seule avec ${n} utilisateur${n > 1 ? "s" : ""}.` : "Aucun nouveau partage.");
      }

      case "share_remove": {
        const id = String(body.id || "");
        const uid = String(body.user_id || "");
        const f = getFolder(id);
        const row = await prisma.gedPartage.findUnique({
          where: { dossierId_userId: { dossierId: id, userId: uid } },
        });
        if (!row) return fail("Partage introuvable.", 404);
        if (!gedCanManageAccess(f, userId, estAdmin) && row.sharedBy !== userId) {
          return fail("Vous ne pouvez retirer que vos propres partages.", 403);
        }
        await prisma.gedPartage.delete({ where: { dossierId_userId: { dossierId: id, userId: uid } } });
        await gedLog(prisma, "dossier_partage_retire", "dossier", id, f.nom, `Utilisateur #${uid}`, actor);
        return ok("Partage retiré.");
      }

      // ── Fichiers : métadonnées ──
      case "file_update": {
        const id = String(body.id || "");
        const f = await getFile(id);
        needEdit(f.dossierId);
        needAdminOrUnlocked(f.dossierId);
        const nom = gedCleanName(String(body.nom || ""), 255);
        if (!nom) return fail("Le nom est obligatoire.");
        const theme = await gedResolveTheme(prisma, body.theme_id || null, String(body.theme_new || ""));
        await prisma.gedFichier.update({
          where: { id },
          data: {
            nomAffichage: nom,
            description: String(body.description || "").trim().slice(0, 2000) || null,
            themeId: theme,
          },
        });
        await gedSyncLabels(prisma, id, String(body.labels || ""), actor);
        await gedLog(prisma, "fichier_modifie", "fichier", id, nom, f.nomAffichage !== nom ? `Ancien nom : ${f.nomAffichage}` : null, actor);
        return ok("Fichier mis à jour.");
      }

      case "file_move": {
        const id = String(body.id || "");
        const dest = String(body.dossier_id || "");
        const f = await getFile(id);
        getFolder(dest);
        needEdit(f.dossierId);
        needEdit(dest);
        needAdminOrUnlocked(f.dossierId);
        needAdminOrUnlocked(dest);
        await prisma.gedFichier.update({ where: { id }, data: { dossierId: dest } });
        await gedLog(prisma, "fichier_deplace", "fichier", id, f.nomAffichage, `Dossier #${f.dossierId} → #${dest}`, actor);
        return ok("Fichier déplacé.");
      }

      case "file_copy": {
        const id = String(body.id || "");
        const dest = String(body.dossier_id || "");
        const f = await getFile(id);
        getFolder(dest);
        if ((levels.get(f.dossierId) || "aucun") === "aucun") {
          return fail("Vous n'avez pas accès à ce fichier.", 403);
        }
        needEdit(dest);
        needAdminOrUnlocked(dest);
        let newId: string;
        try {
          newId = await gedCopyFile(prisma, id, dest, tenantId, userId);
        } catch (e) {
          console.error("GED copie fichier:", e);
          return fail("Erreur lors de la copie du fichier.", 500);
        }
        await gedLog(prisma, "fichier_copie", "fichier", newId, f.nomAffichage, `Copié vers le dossier #${dest} (source #${id})`, actor);
        return ok("Fichier copié.");
      }

      case "folder_copy": {
        const id = String(body.id || "");
        const dest = normParent(body.parent_id);
        const f = getFolder(id);
        if (dest) {
          getFolder(dest);
          needEdit(dest);
          needAdminOrUnlocked(dest);
          if (dest === id || gedDescendantIds(id, allFolders).includes(dest)) {
            return fail("Impossible de copier un dossier dans lui-même ou dans l'un de ses sous-dossiers.");
          }
        }
        let newId: string;
        try {
          newId = await gedCopyFolderRecursive(prisma, id, dest || null, tenantId, userId, folders);
        } catch (e) {
          console.error("GED copie dossier:", e);
          return fail("Erreur lors de la copie du dossier.", 500);
        }
        await gedLog(prisma, "dossier_copie", "dossier", newId, f.nom, `Copié depuis #${id} vers ${dest ? "#" + dest : "la racine"}`, actor);
        return ok("Dossier copié avec ses sous-dossiers et fichiers.");
      }

      case "file_trash": {
        if (!canD) return fail("Vous n'avez pas le droit de supprimer.", 403);
        const id = String(body.id || "");
        const f = await getFile(id);
        needEdit(f.dossierId);
        needAdminOrUnlocked(f.dossierId);
        await prisma.gedFichier.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: userId } });
        await gedLog(prisma, "fichier_supprime", "fichier", id, f.nomAffichage, "Envoyé à la corbeille", actor);
        return ok("Fichier envoyé à la corbeille.");
      }

      case "file_restore": {
        const id = String(body.id || "");
        const f = await getFile(id, true);
        if (!estAdmin && f.uploadedBy !== userId && (levels.get(f.dossierId) || "") !== "modification") {
          return fail("Droits insuffisants pour restaurer ce fichier.", 403);
        }
        const parentAlive = await prisma.gedDossier.findFirst({
          where: { id: f.dossierId, deletedAt: null }, select: { id: true },
        });
        if (!parentAlive) {
          await prisma.gedDossier.updateMany({ where: { id: f.dossierId }, data: { deletedAt: null, deletedBy: null, parentId: null } });
        }
        await prisma.gedFichier.update({ where: { id }, data: { deletedAt: null, deletedBy: null } });
        await gedLog(prisma, "fichier_restaure", "fichier", id, f.nomAffichage, null, actor);
        return ok("Fichier restauré.");
      }

      // ── Corbeille : purge définitive (admin) ──
      case "file_purge":
      case "folder_purge": {
        if (!estAdmin) return fail("Seul un administrateur peut vider la corbeille définitivement.", 403);
        if (action === "file_purge") {
          const f = await getFile(String(body.id || ""), true);
          const versions = await prisma.gedFichierVersion.findMany({ where: { fichierId: f.id } });
          for (const v of versions) await gedDeleteStored(v.cheminStockage);
          await gedDeleteStored(f.cheminStockage);
          await prisma.gedFichierVersion.deleteMany({ where: { fichierId: f.id } });
          await prisma.gedFichierLabel.deleteMany({ where: { fichierId: f.id } });
          await prisma.gedFichier.delete({ where: { id: f.id } });
          await gedLog(prisma, "fichier_purge", "fichier", f.id, f.nomAffichage, "1 fichier supprimé définitivement", actor);
          return ok("Suppression définitive effectuée.");
        }
        const id = String(body.id || "");
        const d = await prisma.gedDossier.findFirst({ where: { id, deletedAt: { not: null } } });
        if (!d) return fail("Dossier introuvable.", 404);
        const all = [...folders, ...(await gedFolders(prisma, true))];
        const folderIds = gedDescendantIds(id, all);
        const files = await prisma.gedFichier.findMany({ where: { dossierId: { in: folderIds } } });
        for (const fr of files) {
          const versions = await prisma.gedFichierVersion.findMany({ where: { fichierId: fr.id } });
          for (const v of versions) await gedDeleteStored(v.cheminStockage);
          await gedDeleteStored(fr.cheminStockage);
          await prisma.gedFichierVersion.deleteMany({ where: { fichierId: fr.id } });
          await prisma.gedFichierLabel.deleteMany({ where: { fichierId: fr.id } });
          await prisma.gedFichier.delete({ where: { id: fr.id } });
        }
        await prisma.gedDossier.deleteMany({ where: { id: { in: folderIds } } });
        await gedLog(prisma, "dossier_purge", "dossier", id, d.nom, `${files.length} fichier(s) supprimé(s) définitivement`, actor);
        return ok("Suppression définitive effectuée.");
      }

      default:
        return fail("Action inconnue.");
    }
  } catch (e) {
    if (e instanceof GedHttpError) return fail(e.message, e.status);
    console.error("GED action error:", e);
    return fail("Erreur serveur", 500);
  }
}

class GedHttpError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}
