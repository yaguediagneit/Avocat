import { NextRequest, NextResponse } from "next/server";
import { guardSuperAdmin } from "@/lib/superadmin";
import { publicPrisma } from "@/lib/prisma";
import { legalDocumentInputSchema, legalSearchWhere } from "@/lib/legal";

export async function GET(req: NextRequest) {
  const ok = await guardSuperAdmin(req);
  if (ok !== true) return ok;

  const sp = req.nextUrl.searchParams;
  const where = {
    ...legalSearchWhere({
      q: sp.get("q") || undefined,
      type: sp.get("type") || undefined,
      source: sp.get("source") || undefined,
      juridiction: sp.get("juridiction") || undefined,
      matiere: sp.get("matiere") || undefined,
      statut: sp.get("statut") || undefined,
      du: sp.get("du") || undefined,
      au: sp.get("au") || undefined,
    }),
    // Le superadmin voit aussi les documents désactivés.
    actif: sp.get("actif") === "false" ? false : undefined,
  };
  if (where.actif === undefined) delete where.actif;

  const take = Math.min(200, parseInt(sp.get("take") || "100", 10) || 100);

  const items = await publicPrisma.legalDocument.findMany({
    where: where as never,
    orderBy: [{ updatedAt: "desc" }],
    take,
    select: {
      id: true,
      type: true,
      numero: true,
      titre: true,
      resume: true,
      juridiction: true,
      matiere: true,
      source: true,
      externalId: true,
      sourceUrl: true,
      statut: true,
      langue: true,
      dateAdoption: true,
      datePublication: true,
      tags: true,
      actif: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { relationsFrom: true, relationsTo: true } },
    },
  });

  return NextResponse.json({ items, total: items.length });
}

export async function POST(req: NextRequest) {
  const ok = await guardSuperAdmin(req);
  if (ok !== true) return ok;

  try {
    const body = await req.json();
    const parsed = legalDocumentInputSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    }

    const doc = await publicPrisma.legalDocument.create({
      data: parsed.data as never,
    });

    return NextResponse.json(doc, { status: 201 });
  } catch (error) {
    console.error("Create legal document error", error);
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code: string }).code === "P2002"
    ) {
      return NextResponse.json(
        { error: "Un document avec cette source et cet identifiant externe existe déjà." },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
