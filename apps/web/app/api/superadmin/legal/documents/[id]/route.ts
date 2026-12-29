import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardSuperAdmin, uuidSchema } from "@/lib/superadmin";
import { publicPrisma } from "@/lib/prisma";
import {
  legalDocumentInputSchema,
  legalRelationInputSchema,
  resolveLegalRelations,
} from "@/lib/legal";

const patchSchema = legalDocumentInputSchema
  .partial()
  .extend({
    relations: z.array(legalRelationInputSchema).max(100).optional(),
  });

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const ok = await guardSuperAdmin(req);
  if (ok !== true) return ok;
  if (!uuidSchema.safeParse(params.id).success) {
    return NextResponse.json({ error: "Identifiant invalide" }, { status: 400 });
  }

  const doc = await publicPrisma.legalDocument.findUnique({
    where: { id: params.id },
    include: {
      relationsFrom: { include: { related: true } },
      relationsTo: { include: { document: true } },
    },
  });
  if (!doc) {
    return NextResponse.json({ error: "Document non trouvé" }, { status: 404 });
  }
  return NextResponse.json(doc);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const ok = await guardSuperAdmin(req);
  if (ok !== true) return ok;
  if (!uuidSchema.safeParse(params.id).success) {
    return NextResponse.json({ error: "Identifiant invalide" }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    }

    const { relations, ...data } = parsed.data;
    const doc = await publicPrisma.legalDocument.update({
      where: { id: params.id },
      data: data as never,
    });

    // Remplacement complet de l'ensemble des relations sortantes
    // lorsqu'elles sont fournies dans le payload.
    if (relations) {
      const resolved = await resolveLegalRelations(publicPrisma, doc.id, relations);
      await publicPrisma.$transaction([
        publicPrisma.legalDocumentRelation.deleteMany({
          where: { documentId: doc.id },
        }),
        ...resolved.map((r) =>
          publicPrisma.legalDocumentRelation.create({
            data: { documentId: doc.id, ...r },
          })
        ),
      ]);
    }

    return NextResponse.json(doc);
  } catch (error) {
    console.error("Update legal document error", error);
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
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code: string }).code === "P2025"
    ) {
      return NextResponse.json({ error: "Document non trouvé" }, { status: 404 });
    }
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const ok = await guardSuperAdmin(req);
  if (ok !== true) return ok;
  if (!uuidSchema.safeParse(params.id).success) {
    return NextResponse.json({ error: "Identifiant invalide" }, { status: 400 });
  }

  try {
    await publicPrisma.legalDocument.delete({ where: { id: params.id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Document non trouvé" }, { status: 404 });
  }
}
