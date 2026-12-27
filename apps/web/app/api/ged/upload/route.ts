import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { guard } from "@/lib/api-guard";
import {
  gedFolders, gedAccessRules, gedShares, gedFolderLevels, gedFolderOrAncestorLocked,
  gedValidateUpload, gedStoreFile, gedSyncLabels, gedResolveTheme, gedLog, gedCanWrite,
} from "@/lib/ged";

function json(data: any, status = 200) {
  return NextResponse.json(data, { status });
}

/**
 * POST /api/ged/upload — upload multiple (mode=new) ou nouvelle version (mode=version).
 * Multipart : files[] + dossier_id|fichier_id, theme_id|theme_new, description, labels, nom|note.
 */
export async function POST(req: NextRequest) {
  const ctx = await guard(req, { resource: "documents", action: "write" });
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient) return json({ ok: false, error: "Accès interdit" }, 403);

  const { prisma, userId, roleInfo, tenantId } = ctx;
  const estAdmin = roleInfo.estAdmin;
  const canW = gedCanWrite(roleInfo);
  if (!canW) return json({ ok: false, error: "Droits insuffisants (lecture seule)." }, 403);

  const actor = {
    userId,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip"),
    userAgent: req.headers.get("user-agent"),
  };

  const allFolders = await gedFolders(prisma);
  const [rules, shares] = await Promise.all([gedAccessRules(prisma), gedShares(prisma)]);
  const levels = gedFolderLevels(allFolders, userId, estAdmin, canW, rules, shares);
  const canEditFolder = (id: string) => (levels.get(id) || "aucun") === "modification";

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ ok: false, error: "Requête multipart invalide." }, 400);
  }

  const mode = String(form.get("mode") || "new");
  const files = form.getAll("files[]").filter((f): f is File => f instanceof File);
  if (!files.length) return json({ ok: false, error: "Aucun fichier reçu (taille maximale dépassée ?)." }, 400);

  // ── Nouvelle version ──
  if (mode === "version") {
    const fid = String(form.get("fichier_id") || "");
    const fichier = await prisma.gedFichier.findFirst({ where: { id: fid, deletedAt: null } });
    if (!fichier) return json({ ok: false, error: "Fichier introuvable." }, 404);
    if (!canEditFolder(fichier.dossierId)) {
      return json({ ok: false, error: "Droits insuffisants sur ce dossier." }, 403);
    }
    if (gedFolderOrAncestorLocked(fichier.dossierId, allFolders, estAdmin)) {
      return json({ ok: false, error: "Dossier verrouillé." }, 403);
    }
    const file = files[0];
    const head = Buffer.from(await file.slice(0, 16).arrayBuffer());
    const valid = gedValidateUpload({ name: file.name, size: file.size, type: file.type }, head);
    if (typeof valid === "string") return json({ ok: false, error: valid }, 422);
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      const rel = await gedStoreFile(bytes, tenantId);
      const n = fichier.versionCourante + 1;
      const hash = crypto.createHash("sha256").update(bytes).digest("hex");
      const name = (file.name || "fichier").slice(0, 255);
      await prisma.$transaction([
        prisma.gedFichierVersion.create({
          data: {
            fichierId: fid, versionNumero: n, nomOriginal: name, cheminStockage: rel,
            taille: bytes.length, mimeType: valid.mime, extension: valid.ext, hashSha256: hash,
            note: String(form.get("note") || "").trim().slice(0, 255) || null, uploadedBy: userId,
          },
        }),
        prisma.gedFichier.update({
          where: { id: fid },
          data: {
            nomOriginal: name, cheminStockage: rel, taille: bytes.length,
            mimeType: valid.mime, extension: valid.ext, hashSha256: hash, versionCourante: n,
          },
        }),
      ]);
      await gedLog(prisma, "fichier_version", "fichier", fid, fichier.nomAffichage, `Version ${n}`, actor);
      return json({ ok: true, results: [{ name, ok: true }] });
    } catch (e) {
      console.error("GED version:", e);
      return json({ ok: false, error: "Erreur lors de l'enregistrement." }, 500);
    }
  }

  // ── Nouveaux fichiers ──
  const dossierId = String(form.get("dossier_id") || "");
  const dossier = allFolders.find((f) => f.id === dossierId && !f.deletedAt);
  if (!dossier) return json({ ok: false, error: "Choisissez un dossier de destination." }, 422);
  if (!canEditFolder(dossierId)) {
    return json({ ok: false, error: "Droits insuffisants sur ce dossier." }, 403);
  }
  if (gedFolderOrAncestorLocked(dossierId, allFolders, estAdmin)) {
    return json({ ok: false, error: "Ce dossier est verrouillé (statut Complet)." }, 403);
  }

  const themeId = await gedResolveTheme(prisma, form.get("theme_id") as string | null, String(form.get("theme_new") || ""));
  const description = String(form.get("description") || "").trim().slice(0, 2000) || null;
  const labels = String(form.get("labels") || "");
  const customName = String(form.get("nom") || "").trim().slice(0, 255);

  const results: { name: string; ok: boolean; error?: string; id?: string }[] = [];
  for (const file of files) {
    const orig = (file.name || "fichier").slice(0, 255);
    const head = Buffer.from(await file.slice(0, 16).arrayBuffer());
    const valid = gedValidateUpload({ name: file.name, size: file.size, type: file.type }, head);
    if (typeof valid === "string") {
      results.push({ name: orig, ok: false, error: valid });
      continue;
    }
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      const rel = await gedStoreFile(bytes, tenantId);
      const hash = crypto.createHash("sha256").update(bytes).digest("hex");
      const base = orig.replace(/\.[^.]+$/, "");
      const display = files.length === 1 && customName ? customName : base;
      const created = await prisma.gedFichier.create({
        data: {
          nomOriginal: orig, nomAffichage: display, description, dossierId, themeId,
          cheminStockage: rel, taille: bytes.length, mimeType: valid.mime, extension: valid.ext,
          hashSha256: hash, uploadedBy: userId,
        },
      });
      await prisma.gedFichierVersion.create({
        data: {
          fichierId: created.id, versionNumero: 1, nomOriginal: orig, cheminStockage: rel,
          taille: bytes.length, mimeType: valid.mime, extension: valid.ext, hashSha256: hash,
          uploadedBy: userId,
        },
      });
      await gedSyncLabels(prisma, created.id, labels, actor);
      await gedLog(prisma, "fichier_upload", "fichier", created.id, display, `Dossier #${dossierId}`, actor);
      results.push({ name: orig, ok: true, id: created.id });
    } catch (e) {
      console.error("GED upload:", e);
      results.push({ name: orig, ok: false, error: "Erreur lors de l'enregistrement." });
    }
  }

  return json({ ok: results.some((r) => r.ok), results });
}

