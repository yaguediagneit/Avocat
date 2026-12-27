import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/api-guard";
import {
  gedCanRead, gedCanWrite, gedFolders, gedAccessRules, gedShares, gedFolderLevels,
  gedReadStored, gedLog, GED_PREVIEWABLE,
} from "@/lib/ged";

/**
 * GET /api/ged/file/[id]/content?mode=view|download&v=n
 * Aperçu / téléchargement contrôlé par les droits de dossier (port de file.php).
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const ctx = await guard(req, { resource: "documents", action: "read" });
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient || !gedCanRead(ctx.roleInfo)) {
    return new NextResponse("Accès refusé.", { status: 403 });
  }

  const { prisma, userId, roleInfo } = ctx;
  const estAdmin = roleInfo.estAdmin;
  const id = params.id;
  const mode = req.nextUrl.searchParams.get("mode") === "view" ? "view" : "download";

  const f = await prisma.gedFichier.findUnique({
    where: { id },
    include: { dossier: { select: { deletedAt: true } } },
  });
  if (!f || ((!f.deletedAt || f.dossier.deletedAt) && !estAdmin)) {
    return new NextResponse("Fichier introuvable.", { status: 404 });
  }

  const allFolders = await gedFolders(prisma);
  const [rules, shares] = await Promise.all([gedAccessRules(prisma), gedShares(prisma)]);
  const levels = gedFolderLevels(allFolders, userId, estAdmin, gedCanWrite(roleInfo), rules, shares);
  if (!estAdmin && (levels.get(f.dossierId) || "aucun") === "aucun") {
    return new NextResponse("Accès refusé à ce dossier.", { status: 403 });
  }

  // Version demandée ?
  let srcKey = f.cheminStockage;
  let srcMeta = { mimeType: f.mimeType, extension: f.extension, nomAffichage: f.nomAffichage };
  const vParam = req.nextUrl.searchParams.get("v");
  if (vParam && parseInt(vParam, 10) !== f.versionCourante) {
    const ver = await prisma.gedFichierVersion.findFirst({
      where: { fichierId: id, versionNumero: parseInt(vParam, 10) },
    });
    if (!ver) return new NextResponse("Version introuvable.", { status: 404 });
    srcKey = ver.cheminStockage;
    srcMeta = { mimeType: ver.mimeType, extension: ver.extension, nomAffichage: f.nomAffichage };
  }

  const data = await gedReadStored(srcKey);
  if (!data) return new NextResponse("Contenu indisponible.", { status: 410 });

  const ext = srcMeta.extension.toLowerCase();
  const inline = mode === "view" && GED_PREVIEWABLE.includes(ext);
  const base = srcMeta.nomAffichage.replace(/\.[^.]+$/, "").replace(/[^\w\-. ()]+/g, "_");
  const downloadName = `${base}.${ext}`;

  await gedLog(
    prisma,
    inline ? "fichier_consulte" : "fichier_telecharge",
    "fichier", id, f.nomAffichage,
    vParam ? `Version ${vParam}` : null,
    { userId, ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip"), userAgent: req.headers.get("user-agent") }
  );

  const headers: Record<string, string> = {
    "Content-Type": inline ? srcMeta.mimeType : "application/octet-stream",
    "Content-Length": String(data.length),
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${downloadName.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  };
  if (ext !== "pdf") {
    headers["Content-Security-Policy"] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
  }
  return new NextResponse(new Uint8Array(data), { headers });
}
