import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/api-guard";
import { gedCanRead } from "@/lib/ged";
import { getGedData, GedDataParams } from "@/lib/ged-data";

/**
 * GET /api/ged/data — toutes les données de la vue GED courante
 * (arborescence, fichiers, recherche, corbeille, accueil).
 */
export async function GET(req: NextRequest) {
  const ctx = await guard(req, { resource: "documents", action: "read" });
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient || !gedCanRead(ctx.roleInfo)) {
    return NextResponse.json({ error: "Accès interdit" }, { status: 403 });
  }

  const sp = req.nextUrl.searchParams;
  const params: GedDataParams = {
    view: sp.get("view") || undefined,
    dossier: sp.get("dossier") || undefined,
    page: sp.get("page") || undefined,
    sort: sp.get("sort") || sp.get("o") || undefined,
    s: sp.get("s") ?? undefined,
    q: sp.get("q") || undefined,
    from: sp.get("from") || undefined,
    to: sp.get("to") || undefined,
    fdossier: sp.get("fdossier") || undefined,
    sub: sp.get("sub") ?? undefined,
    theme: sp.get("theme") || undefined,
    labels: sp.getAll("labels[]").length ? sp.getAll("labels[]") : sp.getAll("labels"),
    user: sp.get("user") || undefined,
    statut: sp.get("statut") || undefined,
  };

  const actor = {
    userId: ctx.userId,
    roleInfo: ctx.roleInfo,
    tenantId: ctx.tenantId,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip"),
    userAgent: req.headers.get("user-agent"),
  };

  try {
    const data = await getGedData(ctx.prisma, actor, params);
    return NextResponse.json(data);
  } catch (e) {
    console.error("GED data error:", e);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
