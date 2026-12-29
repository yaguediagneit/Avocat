import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/api-guard";
import { publicPrisma } from "@/lib/prisma";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const ctx = await guard(req);
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.isClient) {
    return NextResponse.json({ error: "Accès réservé au cabinet" }, { status: 403 });
  }

  const doc = await publicPrisma.legalDocument.findFirst({
    where: { id: params.id, actif: true },
  });
  if (!doc) {
    return NextResponse.json({ error: "Document non trouvé" }, { status: 404 });
  }

  // Relations sortantes (ce document modifie/cite X) et entrantes
  // (d'autres textes se rapportent à lui), avec les documents résolus.
  const [from, to] = await Promise.all([
    publicPrisma.legalDocumentRelation.findMany({
      where: { documentId: doc.id },
      include: {
        related: {
          select: {
            id: true,
            type: true,
            numero: true,
            titre: true,
            statut: true,
            datePublication: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
    publicPrisma.legalDocumentRelation.findMany({
      where: { relatedId: doc.id },
      include: {
        document: {
          select: {
            id: true,
            type: true,
            numero: true,
            titre: true,
            statut: true,
            datePublication: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  return NextResponse.json({
    ...doc,
    relationsFrom: from,
    relationsTo: to,
  });
}
