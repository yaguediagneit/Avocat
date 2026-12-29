import { z } from "zod";
import { PrismaClient as PublicPrismaClient } from "@/prisma/generated/public";
import { tableSearchWhere } from "./search";
import {
  LEGAL_TYPES,
  LEGAL_MATIERES,
  LEGAL_STATUTS,
  LEGAL_RELATION_TYPES,
  LEGAL_LANGUAGES,
} from "./legal-shared";

export * from "./legal-shared";

/* ------------------------------------------------------------------ */
/* Validation (superadmin)                                             */
/* ------------------------------------------------------------------ */

const dateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format AAAA-MM-JJ")
  .optional()
  .nullable()
  .transform((v) => (v ? new Date(`${v}T00:00:00.000Z`) : null));

const tagsField = z
  .array(z.string().min(1).max(80))
  .max(50)
  .optional()
  .nullable()
  .transform((v) => v ?? []);

export const legalDocumentInputSchema = z.object({
  type: z.enum(LEGAL_TYPES),
  numero: z.string().max(120).optional().nullable(),
  titre: z.string().min(1).max(500),
  resume: z.string().max(20000).optional().nullable(),
  texte: z.string().max(500000).optional().nullable(),
  juridiction: z.string().max(200).optional().nullable(),
  matiere: z.enum(LEGAL_MATIERES).optional().nullable(),
  source: z.string().max(60).default("autre"),
  externalId: z.string().max(300).optional().nullable(),
  sourceUrl: z.string().url().max(2000).optional().nullable().or(z.literal("").transform(() => null)),
  statut: z.enum(LEGAL_STATUTS).default("inconnu"),
  langue: z.enum(LEGAL_LANGUAGES).default("fr"),
  dateAdoption: dateField,
  datePublication: dateField,
  tags: tagsField,
  actif: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional().nullable(),
});

export type LegalDocumentInput = z.infer<typeof legalDocumentInputSchema>;

export const legalRelationInputSchema = z.object({
  type: z.enum(LEGAL_RELATION_TYPES),
  /// Cible : id direct (prioritaire), sinon externalId, sinon
  /// (numero + titre) dans la même source.
  targetId: z.string().uuid().optional().nullable(),
  targetExternalId: z.string().max(300).optional().nullable(),
  targetNumero: z.string().max(120).optional().nullable(),
  targetTitre: z.string().max(500).optional().nullable(),
  targetSource: z.string().max(60).optional().nullable(),
  note: z.string().max(500).optional().nullable(),
});

export const legalImportSchema = z.object({
  documents: z
    .array(
      legalDocumentInputSchema.extend({
        relations: z.array(legalRelationInputSchema).max(100).optional().default([]),
      })
    )
    .min(1)
    .max(500),
});

/* ------------------------------------------------------------------ */
/* Recherche structurée                                                */
/* ------------------------------------------------------------------ */

/// Champs texte sur lesquels porte la recherche plein texte.
const SEARCH_FIELDS = [
  "titre",
  "numero",
  "resume",
  "texte",
  "juridiction",
  "matiere",
];

export interface LegalSearchParams {
  q?: string;
  type?: string;
  source?: string;
  juridiction?: string;
  matiere?: string;
  statut?: string;
  /// Bornes de dates (AAAA-MM-JJ) appliquées à datePublication OU
  /// dateAdoption.
  du?: string;
  au?: string;
}

function parseDateParam(v?: string): Date | null {
  if (!v) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/// Construit le `where` Prisma pour la recherche structurée.
/// La requête `q` exige que CHAQUE mot matche au moins un champ
/// (même sémantique que tableSearchWhere des listes cabinet) ; les
/// filtresfacettes sont des égalités strictes.
export function legalSearchWhere(p: LegalSearchParams): Record<string, unknown> {
  const where: Record<string, unknown> = { actif: true };
  const and: Record<string, unknown>[] = [];

  const qWhere = tableSearchWhere(p.q || "", SEARCH_FIELDS);
  if (qWhere.AND) and.push(qWhere);

  if (p.type) where.type = p.type;
  if (p.source) where.source = p.source;
  if (p.juridiction) where.juridiction = p.juridiction;
  if (p.matiere) where.matiere = p.matiere;
  if (p.statut) where.statut = p.statut;

  const du = parseDateParam(p.du);
  const au = parseDateParam(p.au);
  if (du || au) {
    const range: Record<string, Date> = {};
    if (du) range.gte = du;
    if (au) {
      // borne inclusive : minuit du lendemain
      const next = new Date(au);
      next.setUTCDate(next.getUTCDate() + 1);
      range.lt = next;
    }
    and.push({
      OR: [{ datePublication: range }, { dateAdoption: range }],
    });
  }

  if (and.length) where.AND = and;
  return where;
}

/// Facettes (valeurs distinctes + comptages) pour les listes déroulantes,
/// calculées sur le corpus actif en ne retenant que le filtre texte `q`
/// pour que les options restent disponibles pendant le filtrage.
export async function legalFacets(
  prisma: PublicPrismaClient,
  q?: string
) {
  const baseWhere = legalSearchWhere({ q });
  const group = (by: "type" | "source" | "juridiction" | "matiere" | "statut") =>
    prisma.legalDocument.groupBy({
      by: [by],
      where: baseWhere as never,
      _count: { id: true },
      orderBy: { _count: { id: "desc" } },
    });

  const [types, sources, jurisdictions, matieres, statuts] = await Promise.all([
    group("type"),
    group("source"),
    group("juridiction"),
    group("matiere"),
    group("statut"),
  ]);

  const toOptions = (
    rows: { [k: string]: any }[],
    key: string
  ) =>
    rows
      .filter((r) => r[key])
      .map((r) => ({ value: r[key] as string, label: r[key] as string, count: r._count.id }));

  return {
    types: toOptions(types as never, "type"),
    sources: toOptions(sources as never, "source"),
    jurisdictions: toOptions(jurisdictions as never, "juridiction"),
    matieres: toOptions(matieres as never, "matiere"),
    statuts: toOptions(statuts as never, "statut"),
  };
}

/* ------------------------------------------------------------------ */
/* Relations (corpus)                                                  */
/* ------------------------------------------------------------------ */

/// Résout les cibles de relations d'un document du corpus : par
/// externalId (prioritaire, dans `source` ou toutes sources), sinon par
/// (source + numero + titre). Retourne les paires (relatedId, type, note)
/// dédupliquées, en excluant le document lui-même et les cibles introuvables.
export async function resolveLegalRelations(
  prisma: PublicPrismaClient,
  docId: string,
  relations: z.infer<typeof legalRelationInputSchema>[]
): Promise<{ relatedId: string; type: string; note: string | null }[]> {
  const out = new Map<string, { relatedId: string; type: string; note: string | null }>();
  for (const rel of relations) {
    let target = null;
    if (rel.targetId) {
      target = await prisma.legalDocument.findFirst({
        where: { id: rel.targetId, actif: true },
        select: { id: true },
      });
    }
    if (!target && rel.targetExternalId) {
      target = await prisma.legalDocument.findFirst({
        where: { externalId: rel.targetExternalId, actif: true },
        select: { id: true },
      });
    }
    if (!target && rel.targetNumero && rel.targetTitre) {
      target = await prisma.legalDocument.findFirst({
        where: {
          numero: rel.targetNumero,
          titre: rel.targetTitre,
          actif: true,
          ...(rel.targetSource ? { source: rel.targetSource } : {}),
        },
        select: { id: true },
      });
    }
    if (!target || target.id === docId) continue;
    const key = `${docId}:${target.id}:${rel.type}`;
    if (!out.has(key)) {
      out.set(key, { relatedId: target.id, type: rel.type, note: rel.note || null });
    }
  }
  return [...out.values()];
}
