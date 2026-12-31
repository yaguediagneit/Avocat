import "server-only";
import crypto from "crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import { hasPermission, RoleInfo } from "./rbac";
import { uploadDocument, getDocumentBuffer, deleteDocument } from "./s3";

// ─────────────────────────── Constantes ───────────────────────────
// Port de includes/ged_helper.php (GESTIMMO) vers Next.js / Prisma / S3.

export const GED_MAX_SIZE = 10 * 1024 * 1024;
export const GED_JOURNAL_RETENTION_DAYS = 365;

export const GED_ALLOWED_TYPES: Record<string, string[]> = {
  pdf: ["application/pdf"],
  doc: ["application/msword", "application/vnd.ms-office", "application/x-ole-storage", "application/CDFV2", "application/octet-stream"],
  docx: ["application/vnd.openxml-formats-officedocument.wordprocessingml.document", "application/zip"],
  xls: ["application/vnd.ms-excel", "application/vnd.ms-office", "application/x-ole-storage", "application/CDFV2", "application/octet-stream"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/zip"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  gif: ["image/gif"],
  webp: ["image/webp"],
};

export const GED_CANONICAL_MIME: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxml-formats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

export const GED_PREVIEWABLE = ["pdf", "jpg", "jpeg", "png", "gif", "webp"];

export const GED_ACTIONS_LABELS: Record<string, string> = {
  login: "Connexion", login_failed: "Échec de connexion", logout: "Déconnexion",
  fichier_consulte: "Consultation fichier", fichier_telecharge: "Téléchargement fichier",
  fichier_upload: "Upload fichier", fichier_version: "Nouvelle version",
  fichier_modifie: "Modification fichier", fichier_deplace: "Déplacement fichier",
  fichier_supprime: "Suppression fichier", fichier_restaure: "Restauration fichier",
  fichier_purge: "Purge fichier", fichier_copie: "Copie fichier",
  dossier_consulte: "Consultation dossier", dossier_cree: "Création dossier",
  dossier_renomme: "Renommage dossier", dossier_deplace: "Déplacement dossier",
  dossier_supprime: "Suppression dossier", dossier_restaure: "Restauration dossier",
  dossier_purge: "Purge dossier", dossier_acces: "Modification des accès dossier",
  dossier_partage: "Partage dossier", dossier_partage_retire: "Retrait partage dossier",
  dossier_statut: "Changement de statut dossier", dossier_copie: "Copie dossier",
  theme_cree: "Création thème", label_cree: "Création label",
};

export const GED_LEVEL_RANK: Record<string, number> = { aucun: 0, lecture: 1, modification: 2 };
export type GedLevel = "aucun" | "lecture" | "modification";

// ─────────────────────────── Droits ───────────────────────────
// La GED a sa propre ressource « ged » dans le paramétrage des rôles
// (lecture / écriture / suppression). Compatibilité : un rôle dont les
// permissions ne contiennent pas la clé « ged » retombe sur la
// permission « documents » (comportement historique) ; dès que la clé
// existe — même vide — elle fait foi et permet de couper l'accès.
// Le journal est réservé aux admins.

function gedPerm(role: RoleInfo, action: string): boolean {
  const perms = role.permissions || {};
  if (Object.prototype.hasOwnProperty.call(perms, "ged")) {
    return hasPermission(role, "ged", action);
  }
  return hasPermission(role, "documents", action);
}

export function gedCanRead(role: RoleInfo): boolean {
  return gedPerm(role, "read");
}

export function gedCanWrite(role: RoleInfo): boolean {
  return gedCanRead(role) && gedPerm(role, "write");
}

export function gedCanDelete(role: RoleInfo): boolean {
  return gedCanWrite(role) && (role.estAdmin || gedPerm(role, "delete"));
}

export function gedCanViewJournal(role: RoleInfo): boolean {
  return role.estAdmin;
}

export function gedRoleLabel(role: RoleInfo, canWrite: boolean): string {
  if (role.estAdmin) return "Administrateur";
  return canWrite ? "Éditeur" : "Lecteur";
}

// ─────────────────────────── Chiffrement au repos (optionnel) ───────────────────────────

function gedEncryptionKey(): Buffer | null {
  const k = process.env.GED_ENCRYPT_KEY;
  if (!k) return null;
  const raw = Buffer.from(k, "base64");
  if (raw.length === 32) return raw;
  return crypto.createHash("sha256").update(k).digest();
}

// ─────────────────────────── Stockage S3 ───────────────────────────

function gedStoreKey(tenantId: string, encrypted: boolean): string {
  const stamp = new Date();
  const ym = `${stamp.getUTCFullYear()}/${String(stamp.getUTCMonth() + 1).padStart(2, "0")}`;
  return `tenants/${tenantId}/ged/${ym}/${crypto.randomBytes(20).toString("hex")}${encrypted ? ".enc" : ""}`;
}

/** Stocke le contenu (chiffré AES-256-GCM si GED_ENCRYPT_KEY est défini). Retourne la clé S3. */
export async function gedStoreFile(data: Buffer, tenantId: string): Promise<string> {
  const key = gedEncryptionKey();
  let body = data;
  let s3Key = gedStoreKey(tenantId, !!key);
  if (key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([cipher.update(data), cipher.final()]);
    const tag = cipher.getAuthTag();
    body = Buffer.concat([iv, tag, enc]);
    s3Key += ".enc";
  }
  await uploadDocument(s3Key, body, "application/octet-stream");
  return s3Key;
}

export async function gedReadStored(s3Key: string): Promise<Buffer | null> {
  if (s3Key.includes("..")) return null;
  let data: Buffer;
  try {
    data = await getDocumentBuffer(s3Key);
  } catch {
    return null;
  }
  if (s3Key.endsWith(".enc")) {
    const key = gedEncryptionKey();
    if (!key || data.length < 28) return null;
    try {
      const iv = data.subarray(0, 12);
      const tag = data.subarray(12, 28);
      const enc = data.subarray(28);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]);
    } catch {
      return null;
    }
  }
  return data;
}

export async function gedDeleteStored(s3Key: string): Promise<void> {
  if (s3Key.includes("..")) return;
  try {
    await deleteDocument(s3Key);
  } catch {
    // La purge physique ne doit jamais bloquer la suppression logique.
  }
}

/** Copie physique d'un objet stocké (chiffré ou non). Retourne la nouvelle clé S3. */
export async function gedCopyStored(s3Key: string, tenantId: string): Promise<string> {
  if (s3Key.includes("..")) throw new Error("Chemin invalide.");
  const data = await getDocumentBuffer(s3Key);
  return gedStoreFile(data, tenantId);
}

// ─────────────────────────── Validation & formats ───────────────────────────

export function gedFmtSize(b: number | bigint): string {
  let v = Number(b);
  const units = ["o", "Ko", "Mo", "Go"];
  for (let i = 0; i < units.length; i++) {
    if (v < 1024 || i === units.length - 1) {
      return (i === 0 ? String(Math.round(v)) : v.toFixed(v < 10 ? 1 : 0).replace(".", ",")) + " " + units[i];
    }
    v /= 1024;
  }
  return "";
}

export function gedFileIcon(ext: string): [string, string] {
  const e = ext.toLowerCase();
  if (e === "pdf") return ["file-text", "#ef4444"];
  if (["doc", "docx"].includes(e)) return ["file-text", "#2563eb"];
  if (["xls", "xlsx"].includes(e)) return ["file-spreadsheet", "#16a34a"];
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(e)) return ["image", "#8b5cf6"];
  return ["file", "#64748b"];
}

export function gedCleanName(name: string, max = 180): string {
  const cleaned = name.replace(/[\x00-\x1F\x7F/\\]+/g, " ").trim().replace(/\s+/g, " ");
  return cleaned.slice(0, max);
}

/** Vérifie taille, extension, MIME déclaré et signatures magiques. */
export function gedValidateUpload(file: { name: string; size: number; type: string }, head: Buffer): string | { ext: string; mime: string } {
  if (file.size <= 0) return "Fichier vide.";
  if (file.size > GED_MAX_SIZE) return `Fichier trop volumineux (max ${gedFmtSize(GED_MAX_SIZE)}).`;
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!GED_ALLOWED_TYPES[ext]) return "Type non autorisé (PDF, Word, Excel, images uniquement).";
  const allowed = GED_ALLOWED_TYPES[ext];
  const mime = file.type || "";
  // Le MIME déclaré est indicatif : on privilégie la signature magique.
  const magic = gedMagicOk(ext, head);
  if (magic === false) return "Le contenu du fichier ne correspond pas à son extension.";
  if (magic === null && mime && !allowed.includes(mime) && !allowed.includes("application/octet-stream")) {
    return "Le type MIME du fichier n'est pas autorisé pour cette extension.";
  }
  return { ext, mime: GED_CANONICAL_MIME[ext] };
}

/** true = signature reconnue, false = incohérente, null = pas de signature exploitable. */
function gedMagicOk(ext: string, head: Buffer): boolean | null {
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  switch (ext) {
    case "pdf": return head.subarray(0, 5).toString("latin1") === "%PDF-" ? true : false;
    case "png": return starts(0x89, 0x50, 0x4e, 0x47) ? true : false;
    case "jpg": case "jpeg": return starts(0xff, 0xd8, 0xff) ? true : false;
    case "gif": return head.subarray(0, 3).toString("latin1") === "GIF" ? true : false;
    case "webp": return head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP" ? true : false;
    case "docx": case "xlsx": return starts(0x50, 0x4b, 0x03, 0x04) ? true : false;
    case "doc": case "xls": return starts(0xd0, 0xcf, 0x11, 0xe0) ? true : false;
    default: return null;
  }
}

// ─────────────────────────── Journal ───────────────────────────

export interface GedActor {
  userId: string;
  ip?: string | null;
  userAgent?: string | null;
}

export async function gedLog(
  prisma: PrismaClient,
  action: string,
  objetType: string,
  objetId: string | number | null,
  objetNom: string | null,
  details: string | null,
  actor?: GedActor
): Promise<void> {
  try {
    await prisma.gedJournal.create({
      data: {
        userId: actor?.userId || null,
        action,
        objetType,
        objetId: objetId != null ? String(objetId) : null,
        objetNom: objetNom ? objetNom.slice(0, 255) : null,
        details,
        ipAddress: actor?.ip?.slice(0, 45) || null,
        userAgent: actor?.userAgent?.slice(0, 255) || null,
      },
    });
  } catch (e) {
    console.error("GED journal:", e);
  }
}

// Purge quotidienne du journal (throttle en mémoire par processus).
const purgeState = (globalThis as any).__gedPurgeState || ((globalThis as any).__gedPurgeState = { at: 0 });
export async function gedPurgeJournal(prisma: PrismaClient): Promise<void> {
  if (Date.now() - purgeState.at < 24 * 3600 * 1000) return;
  purgeState.at = Date.now();
  try {
    const limit = new Date(Date.now() - GED_JOURNAL_RETENTION_DAYS * 24 * 3600 * 1000);
    await prisma.gedJournal.deleteMany({ where: { createdAt: { lt: limit } } });
  } catch (e) {
    console.error("GED purge journal:", e);
  }
}

// ─────────────────────────── Dossiers : arborescence & droits ───────────────────────────

export interface GedFolderRow {
  id: string;
  nom: string;
  parentId: string | null;
  statut: string;
  statutId: string | null;
  verrouille: boolean;
  createdBy: string;
  deletedAt: Date | null;
  createdAt: Date;
}

export async function gedFolders(prisma: PrismaClient, trash = false): Promise<GedFolderRow[]> {
  return prisma.gedDossier.findMany({
    where: trash ? { deletedAt: { not: null } } : { deletedAt: null },
    orderBy: { nom: "asc" },
  }) as Promise<GedFolderRow[]>;
}

export function gedFolderMap(folders: GedFolderRow[]): Map<string, GedFolderRow[]> {
  const map = new Map<string, GedFolderRow[]>();
  for (const f of folders) {
    const key = f.parentId || "";
    const list = map.get(key) || [];
    list.push(f);
    map.set(key, list);
  }
  return map;
}

export function gedDescendantIds(rootId: string, folders: GedFolderRow[]): string[] {
  const map = gedFolderMap(folders);
  const out = [rootId];
  const stack = [rootId];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of map.get(cur) || []) {
      out.push(c.id);
      stack.push(c.id);
    }
  }
  return out;
}

export function gedBreadcrumb(id: string, folders: GedFolderRow[]): GedFolderRow[] {
  const by = new Map<string, GedFolderRow>(folders.map((f) => [f.id, f]));
  const trail: GedFolderRow[] = [];
  let cur: string | null = id;
  let guard = 0;
  while (cur && by.has(cur) && guard++ < 50) {
    const f: GedFolderRow = by.get(cur)!;
    trail.unshift(f);
    cur = f.parentId;
  }
  return trail;
}

export function gedFolderOptions(
  folders: GedFolderRow[],
  excludeId?: string | null,
  onlyIds?: Set<string> | null
): { id: string; label: string }[] {
  const map = gedFolderMap(folders);
  const skip = excludeId ? new Set(gedDescendantIds(excludeId, folders)) : new Set<string>();
  const out: { id: string; label: string }[] = [];
  const walk = (parent: string, depth: number) => {
    for (const f of map.get(parent) || []) {
      if (skip.has(f.id)) continue;
      if (onlyIds && !onlyIds.has(f.id)) {
        walk(f.id, depth + 1);
        continue;
      }
      out.push({ id: f.id, label: "— ".repeat(depth) + f.nom });
      walk(f.id, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

/** Restrictions explicites [dossierId][userId] => niveau ('aucun'|'lecture'). Absence = modification. */
export async function gedAccessRules(prisma: PrismaClient): Promise<Map<string, Map<string, string>>> {
  const rows = await prisma.gedDossierAcces.findMany();
  const out = new Map<string, Map<string, string>>();
  for (const r of rows) {
    let m = out.get(r.dossierId);
    if (!m) out.set(r.dossierId, (m = new Map()));
    m.set(r.userId, r.niveau);
  }
  return out;
}

/** Partages en lecture seule [dossierId][userId] => sharedBy. */
export async function gedShares(prisma: PrismaClient): Promise<Map<string, Map<string, string>>> {
  const rows = await prisma.gedPartage.findMany();
  const out = new Map<string, Map<string, string>>();
  for (const r of rows) {
    let m = out.get(r.dossierId);
    if (!m) out.set(r.dossierId, (m = new Map()));
    m.set(r.userId, r.sharedBy);
  }
  return out;
}

/**
 * Niveau d'accès de l'utilisateur pour chaque dossier : 'aucun' | 'lecture' | 'modification'.
 * Admin : tout en modification. Sinon le niveau le plus restrictif de la chaîne
 * parent → dossier s'applique ; un partage garantit au moins la lecture.
 */
export function gedFolderLevels(
  folders: GedFolderRow[],
  userId: string,
  estAdmin: boolean,
  canWrite: boolean,
  rules: Map<string, Map<string, string>>,
  shares: Map<string, Map<string, string>>
): Map<string, GedLevel> {
  const by = new Map<string, GedFolderRow>(folders.map((f) => [f.id, f]));
  const baseMax: GedLevel = canWrite ? "modification" : "lecture";
  const levels = new Map<string, GedLevel>();
  for (const [id] of by) {
    let rank = GED_LEVEL_RANK[baseMax];
    if (!estAdmin) {
      let cur: string | null = id;
      let guard = 0;
      let shared = false;
      while (cur && by.has(cur) && guard++ < 50) {
        const f: GedFolderRow = by.get(cur)!;
        if (f.createdBy !== userId) {
          const rule = rules.get(cur)?.get(userId);
          if (rule && rule in GED_LEVEL_RANK) rank = Math.min(rank, GED_LEVEL_RANK[rule]);
        }
        if (shares.get(cur)?.has(userId)) shared = true;
        cur = f.parentId;
      }
      if (shared) rank = Math.max(rank, GED_LEVEL_RANK.lecture);
    } else {
      rank = GED_LEVEL_RANK.modification;
    }
    levels.set(id, (["aucun", "lecture", "modification"] as GedLevel[])[rank]);
  }
  return levels;
}

export function gedFolderLevel(
  folderId: string,
  folders: GedFolderRow[],
  userId: string,
  estAdmin: boolean,
  canWrite: boolean,
  rules: Map<string, Map<string, string>>,
  shares: Map<string, Map<string, string>>
): GedLevel {
  return gedFolderLevels(folders, userId, estAdmin, canWrite, rules, shares).get(folderId) || "aucun";
}

export function gedFolderOrAncestorLocked(folderId: string, folders: GedFolderRow[], estAdmin: boolean): boolean {
  if (estAdmin) return false;
  for (const f of gedBreadcrumb(folderId, folders)) {
    if (f.verrouille) return true;
  }
  return false;
}

export function gedCanManageAccess(folder: GedFolderRow, userId: string, estAdmin: boolean): boolean {
  return estAdmin || folder.createdBy === userId;
}

// ─────────────────────────── Thèmes & labels ───────────────────────────

export async function gedSeedDefaults(prisma: PrismaClient): Promise<void> {
  const n = await prisma.gedTheme.count();
  if (n > 0) return;
  const defaults: [string, string][] = [
    ["Administratif", "#3b82f6"], ["Juridique", "#8b5cf6"], ["Financier", "#10b981"],
    ["Technique", "#f59e0b"], ["Ressources humaines", "#ec4899"],
  ];
  for (const [nom, couleur] of defaults) {
    await prisma.gedTheme.upsert({ where: { nom }, update: {}, create: { nom, couleur } });
  }
}

export async function gedResolveTheme(
  prisma: PrismaClient,
  themeId: string | null | undefined,
  newName: string
): Promise<string | null> {
  const name = gedCleanName(newName, 120);
  if (name) {
    const existing = await prisma.gedTheme.findUnique({ where: { nom: name } });
    if (existing) return existing.id;
    const created = await prisma.gedTheme.create({ data: { nom: name } });
    return created.id;
  }
  if (!themeId) return null;
  const t = await prisma.gedTheme.findUnique({ where: { id: themeId } });
  return t ? t.id : null;
}

const GED_LABEL_PALETTE = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"];

export async function gedSyncLabels(prisma: PrismaClient, fichierId: string, csv: string, actor?: GedActor): Promise<void> {
  const names = [...new Set(
    csv.split(/[,;\n]+/).map((n) => gedCleanName(n, 100)).filter(Boolean)
  )].slice(0, 15);
  await prisma.gedFichierLabel.deleteMany({ where: { fichierId } });
  for (const n of names) {
    let label = await prisma.gedLabel.findUnique({ where: { nom: n } });
    if (!label) {
      const couleur = GED_LABEL_PALETTE[crc32(n) % GED_LABEL_PALETTE.length];
      label = await prisma.gedLabel.create({ data: { nom: n, couleur } });
      await gedLog(prisma, "label_cree", "label", label.id, n, null, actor);
    }
    await prisma.gedFichierLabel.upsert({
      where: { fichierId_labelId: { fichierId, labelId: label.id } },
      update: {},
      create: { fichierId, labelId: label.id },
    });
  }
}

function crc32(str: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i);
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ─────────────────────────── Copie de fichiers & dossiers ───────────────────────────

/** Copie un fichier (ligne + versions + labels) vers un dossier de destination. */
export async function gedCopyFile(
  prisma: PrismaClient,
  fileId: string,
  destFolderId: string,
  tenantId: string,
  uid: string
): Promise<string> {
  const f = await prisma.gedFichier.findFirst({ where: { id: fileId, deletedAt: null } });
  if (!f) throw new Error("Fichier introuvable.");
  const rel = await gedCopyStored(f.cheminStockage, tenantId);
  const created = await prisma.gedFichier.create({
    data: {
      nomOriginal: f.nomOriginal, nomAffichage: f.nomAffichage, description: f.description,
      dossierId: destFolderId, themeId: f.themeId, cheminStockage: rel, taille: f.taille,
      mimeType: f.mimeType, extension: f.extension, hashSha256: f.hashSha256,
      versionCourante: f.versionCourante, uploadedBy: uid,
    },
  });
  const versions = await prisma.gedFichierVersion.findMany({
    where: { fichierId: fileId }, orderBy: { versionNumero: "asc" },
  });
  for (const v of versions) {
    const vRel = v.cheminStockage === f.cheminStockage ? rel : await gedCopyStored(v.cheminStockage, tenantId);
    await prisma.gedFichierVersion.create({
      data: {
        fichierId: created.id, versionNumero: v.versionNumero, nomOriginal: v.nomOriginal,
        cheminStockage: vRel, taille: v.taille, mimeType: v.mimeType, extension: v.extension,
        hashSha256: v.hashSha256, note: v.note, uploadedBy: uid,
      },
    });
  }
  const labels = await prisma.gedFichierLabel.findMany({ where: { fichierId: fileId } });
  for (const l of labels) {
    await prisma.gedFichierLabel.upsert({
      where: { fichierId_labelId: { fichierId: created.id, labelId: l.labelId } },
      update: {},
      create: { fichierId: created.id, labelId: l.labelId },
    });
  }
  return created.id;
}

/** Copie récursive d'un dossier (sous-dossiers et fichiers). Retourne l'id du nouveau dossier. */
export async function gedCopyFolderRecursive(
  prisma: PrismaClient,
  srcId: string,
  destParentId: string | null,
  tenantId: string,
  uid: string,
  visibleFolders: GedFolderRow[]
): Promise<string> {
  const src = visibleFolders.find((vf) => vf.id === srcId);
  if (!src) throw new Error("Dossier source introuvable.");
  let nom = gedCleanName(src.nom);
  let i = 1;
  const sibling = await prisma.gedDossier.findFirst({
    where: { deletedAt: null, nom, parentId: destParentId ?? null },
    select: { id: true },
  });
  while (sibling) {
    nom = `${gedCleanName(src.nom)} (${++i})`;
    const again = await prisma.gedDossier.findFirst({
      where: { deletedAt: null, nom, parentId: destParentId ?? null }, select: { id: true },
    });
    if (!again) break;
  }
  const created = await prisma.gedDossier.create({
    data: {
      nom, parentId: destParentId, statut: src.statut, statutId: src.statutId,
      verrouille: false, createdBy: uid,
    },
  });
  const files = await prisma.gedFichier.findMany({ where: { dossierId: srcId, deletedAt: null } });
  for (const f of files) await gedCopyFile(prisma, f.id, created.id, tenantId, uid);
  const map = gedFolderMap(visibleFolders);
  for (const child of map.get(srcId) || []) {
    await gedCopyFolderRecursive(prisma, child.id, created.id, tenantId, uid, visibleFolders);
  }
  return created.id;
}

// ─────────────────────────── Statistiques ───────────────────────────

export async function gedStats(
  prisma: PrismaClient,
  visibleFolderIds: string[]
): Promise<{ en_cours: number; complet: number; fichiers: number; espace: number }> {
  const ids = visibleFolderIds.length ? visibleFolderIds : ["00000000-0000-0000-0000-000000000000"];
  const idList = Prisma.join(ids);
  const [fold, files, oldVersions] = await Promise.all([
    prisma.gedDossier.groupBy({ by: ["statut"], where: { deletedAt: null }, _count: true }),
    prisma.$queryRaw<{ n: bigint; t: bigint }[]>`
      SELECT COUNT(*)::bigint AS n, COALESCE(SUM(taille),0)::bigint AS t
      FROM ged_fichiers
      WHERE "deletedAt" IS NULL AND "dossierId" IN (${idList})`,
    prisma.$queryRaw<{ t: bigint }[]>`
      SELECT COALESCE(SUM(v.taille),0)::bigint AS t
      FROM ged_fichier_versions v
      JOIN ged_fichiers f ON f.id = v."fichierId"
      WHERE f."deletedAt" IS NULL AND v."versionNumero" <> f."versionCourante"
        AND f."dossierId" IN (${idList})`,
  ]);
  const s: Record<string, number> = { en_cours: 0, complet: 0 };
  for (const r of fold) s[r.statut] = r._count;
  return {
    en_cours: s.en_cours || 0,
    complet: s.complet || 0,
    fichiers: Number(files[0]?.n || 0),
    espace: Number(files[0]?.t || 0) + Number(oldVersions[0]?.t || 0),
  };
}
