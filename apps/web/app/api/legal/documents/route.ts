import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/api-guard";
import { publicPrisma } from "@/lib/prisma";
import { legalFacets, legalSearchWhere, LEGAL_TYPE_LABELS, LEGAL_MATIERE_LABELS, LEGAL_STATUT_LABELS, LEGAL_SOURCES } from "@/lib/legal";

export async function GET(req: NextRequest) {
  const ctx = await guard(req);
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient) {
    return NextResponse.json({ error: "Accès réservé au cabinet" }, { status: 403 });
  }

  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(sp.get("pageSize") || "20", 10) || 20));

  const where = legalSearchWhere({
    q: sp.get("q") || undefined,
    type: sp.get("type") || undefined,
    source: sp.get("source") || undefined,
    juridiction: sp.get("juridiction") || undefined,
    matiere: sp.get("matiere") || undefined,
    statut: sp.get("statut") || undefined,
    du: sp.get("du") || undefined,
    au: sp.get("au") || undefined,
  });

  const [total, items, facets] = await Promise.all([
    publicPrisma.legalDocument.count({ where: where as never }),
    publicPrisma.legalDocument.findMany({
      where: where as never,
      orderBy: [
        { datePublication: { sort: "desc", nulls: "last" } },
        { titre: "asc" },
      ],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        type: true,
        numero: true,
        titre: true,
        resume: true,
        juridiction: true,
        matiere: true,
        source: true,
        sourceUrl: true,
        statut: true,
        dateAdoption: true,
        datePublication: true,
        tags: true,
      },
    }),
    legalFacets(publicPrisma, sp.get("q") || undefined),
  ]);

  return NextResponse.json({
    items,
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    facets: {
      ...facets,
      labels: {
        types: LEGAL_TYPE_LABELS,
        matieres: LEGAL_MATIERE_LABELS,
        statuts: LEGAL_STATUT_LABELS,
        sources: Object.fromEntries(
          Object.entries(LEGAL_SOURCES).map(([k, v]) => [k, v.nom])
        ),
      },
    },
  });
}
