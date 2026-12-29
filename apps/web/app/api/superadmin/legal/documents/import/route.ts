import { NextRequest, NextResponse } from "next/server";
import { guardSuperAdmin } from "@/lib/superadmin";
import { publicPrisma } from "@/lib/prisma";
import { legalImportSchema, resolveLegalRelations, type LegalDocumentInput } from "@/lib/legal";

/**
 * Import en masse de documents juridiques (JSON), destiné au pipeline
 * d'ingestion des sources officielles (SenLII, Primature, Conseil
 * constitutionnel, Cour suprême, JURICAF…).
 *
 * Format attendu :
 * {
 *   "documents": [
 *     {
 *       "type": "loi", "numero": "2001-03", "titre": "…",
 *       "resume": "…", "texte": "…", "juridiction": "Sénégal",
 *       "matiere": "civil", "source": "senlii",
 *       "externalId": "…", "sourceUrl": "https://…",
 *       "statut": "en_vigueur",
 *       "dateAdoption": "2001-01-22", "datePublication": "2001-02-01",
 *       "tags": ["…"],
 *       "relations": [
 *         { "type": "modifie", "targetNumero": "…", "targetTitre": "…",
 *           "targetSource": "primature" }
 *       ]
 *     }
 *   ]
 * }
 *
 * Upsert : un document existant est reconnu par (source, externalId)
 * quand externalId est fourni, sinon par (source, numero, titre).
 */
export async function POST(req: NextRequest) {
  const ok = await guardSuperAdmin(req);
  if (ok !== true) return ok;

  try {
    const body = await req.json();
    const parsed = legalImportSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    }

    let created = 0;
    let updated = 0;
    let relationsCreated = 0;
    const errors: { index: number; titre: string; error: string }[] = [];
    const ids = new Map<number, string>();

    for (let i = 0; i < parsed.data.documents.length; i++) {
      const { relations, ...input } = parsed.data.documents[i];
      try {
        // Recherche du document existant : externalId prioritaire,
        // sinon couple (source, numero, titre).
        let existing = null;
        if (input.externalId) {
          existing = await publicPrisma.legalDocument.findUnique({
            where: {
              source_externalId: {
                source: input.source,
                externalId: input.externalId,
              },
            },
            select: { id: true },
          });
        }
        if (!existing && input.numero) {
          existing = await publicPrisma.legalDocument.findFirst({
            where: {
              source: input.source,
              numero: input.numero,
              titre: input.titre,
            },
            select: { id: true },
          });
        }

        const doc = existing
          ? await publicPrisma.legalDocument.update({
              where: { id: existing.id },
              data: { ...input, actif: true } as never,
            })
          : await publicPrisma.legalDocument.create({
              data: input as never,
            });

        if (existing) updated++;
        else created++;
        ids.set(i, doc.id);
      } catch (e) {
        errors.push({
          index: i,
          titre: input.titre,
          error: e instanceof Error ? e.message : "Erreur inconnue",
        });
      }
    }

    // Relations dans un second temps : les cibles peuvent être des
    // documents importés dans le même lot.
    for (let i = 0; i < parsed.data.documents.length; i++) {
      const docId = ids.get(i);
      const relations = parsed.data.documents[i].relations;
      if (!docId || !relations?.length) continue;

      // Les cibles par (numero, titre) doivent d'abord exister en base ;
      // on tente la résolution, les introuvables sont ignorées.
      const resolved = await resolveLegalRelations(publicPrisma, docId, relations);
      for (const r of resolved) {
        try {
          await publicPrisma.legalDocumentRelation.upsert({
            where: {
              documentId_relatedId_type: {
                documentId: docId,
                relatedId: r.relatedId,
                type: r.type,
              },
            },
            update: { note: r.note },
            create: { documentId: docId, ...r },
          });
          relationsCreated++;
        } catch {
          // doublon ou cible invalide : ignoré
        }
      }
    }

    return NextResponse.json({
      created,
      updated,
      relationsCreated,
      errors,
    });
  } catch (error) {
    console.error("Legal import error", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
