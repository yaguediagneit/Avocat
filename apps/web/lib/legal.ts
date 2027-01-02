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
  texte: z.string().max(2000000).optional().nullable(),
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

/* ------------------------------------------------------------------ */
/* Recherche plein texte (PostgreSQL FTS)                              */
/* ------------------------------------------------------------------ */

/// Colonne tsvector stockée, maintenue par le trigger de
/// scripts/legal-indexes.sql (titre+numéro A / resume B / texte C,
/// unaccent + stemming 'french'). Persistée → le WHERE et le ts_rank la
/// lisent sans réévaluer to_tsvector sur `texte`.
const FTS_COLUMN = "search_vector";

export interface LegalFtsItem {
  id: string;
  type: string;
  numero: string | null;
  titre: string;
  resume: string | null;
  juridiction: string | null;
  matiere: string | null;
  source: string;
  sourceUrl: string | null;
  statut: string;
  dateAdoption: Date | null;
  datePublication: Date | null;
  tags: unknown;
}

export interface LegalFtsResult {
  items: LegalFtsItem[];
  total: number;
}

/// Échappe % et _ pour un usage dans un motif ILIKE.
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/// Recherche plein texte « intelligente » :
///   - websearch_to_tsquery('french') : ET entre les mots, racinisation
///     (« divorcé » trouve « divorce »), insensible aux accents
///     (« penal » trouve « pénal »), supporte "phrases" et -exclusions ;
///   - repli ILIKE/trigramme sur titre/numéro pour les requêtes courtes
///     ou mal orthographiées (le score FTS reste prioritaire au tri) ;
///   - résultats classés par ts_rank + similarité titre, puis date.
export async function legalSearchFts(
  prisma: PublicPrismaClient,
  p: LegalSearchParams & { page?: number; pageSize?: number }
): Promise<LegalFtsResult> {
  const page = Math.max(1, p.page || 1);
  const pageSize = Math.min(100, Math.max(1, p.pageSize || 20));
  const q = (p.q || "").trim();

  const params: unknown[] = [];
  const bind = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const where: string[] = ["actif"];

  if (p.type) where.push(`type = ${bind(p.type)}`);
  if (p.source) where.push(`source = ${bind(p.source)}`);
  if (p.juridiction) where.push(`juridiction = ${bind(p.juridiction)}`);
  if (p.matiere) where.push(`matiere = ${bind(p.matiere)}`);
  if (p.statut) where.push(`statut = ${bind(p.statut)}`);

  const du = parseDateParam(p.du);
  const au = parseDateParam(p.au);
  if (du || au) {
    const auNext = au ? new Date(au.getTime() + 86400000) : null;
    const dateCond = (col: string) => {
      const parts: string[] = [];
      if (du) parts.push(`${col} >= ${bind(du)}`);
      if (auNext) parts.push(`${col} < ${bind(auNext)}`);
      return parts.length ? `(${parts.join(" AND ")})` : "true";
    };
    where.push(`(${dateCond('"datePublication"')} OR ${dateCond('"dateAdoption"')})`);
  }

  let matchSql = "true";
  let rankSql = "0::float";
  let orderSql = `"datePublication" DESC NULLS LAST, titre ASC`;

  if (q) {
    const qi = bind(q);
    const tsq = `websearch_to_tsquery('french', immutable_unaccent(${qi}))`;
    // Repli lexical pour les requêtes mal orthographiées : chaque
    // terme (≥ 3 car.) doit apparaître en sous-chaîne (titre, résumé,
    // numéro) ou via similarité de mot dans le titre
    // (word_similarity > 0,3 : « construcion »/« divroce » trouvent
    // « construction »/« divorce »). AND entre termes = même
    // sémantique que le FTS ; OR avec le FTS = rappel maximal,
    // le score prime au tri.
    const terms = q
      .split(/\s+/)
      .map((t) => t.replace(/[^\p{L}\p{N}'-]/gu, ""))
      .filter((t) => t.length >= 3)
      .slice(0, 8);
    const fuzzyFallback = terms.length
      ? ` OR (${terms
          .map((t) => {
            const te = bind(escapeLike(t));
            const tw = bind(t.toLowerCase());
            return `((titre ILIKE '%' || ${te} || '%' ESCAPE '\\' OR resume ILIKE '%' || ${te} || '%' ESCAPE '\\' OR numero ILIKE '%' || ${te} || '%' ESCAPE '\\' OR word_similarity(${tw}, lower(titre)) > 0.3))`;
          })
          .join(" AND ")})`
      : "";
    matchSql = `(${FTS_COLUMN} @@ ${tsq}${fuzzyFallback})`;
    // Part des mots de la requête présents dans le titre (sans accents) :
    // un texte dont le titre contient les termes recherchés passe devant
    // un gros code qui les mentionne seulement dans son corps.
    const titleTerms = terms.length
      ? `((${terms
          .map(
            (t) =>
              `(CASE WHEN immutable_unaccent(lower(titre)) LIKE '%' || immutable_unaccent(${bind(escapeLike(t.toLowerCase()))}) || '%' ESCAPE '\\' THEN 1 ELSE 0 END)`
          )
          .join(" + ")})::float / ${terms.length} * 0.8)`
      : "0";
    // Les bonus « Code … » ne valent que pour une recherche de code
    // (« code électoral ») — sinon ils écrasent tout texte précis.
    const codeBoost = /(^|[^\p{L}])codes?([^\p{L}]|$)/iu.test(q)
      ? `+ CASE WHEN titre ~* '^code([^[:alnum:]]|$)' THEN 0.8 ELSE 0 END
      + CASE WHEN tags::text LIKE '%"code"%' THEN 0.7 ELSE 0 END`
      : "";
    rankSql = `(
      ts_rank(${FTS_COLUMN}, ${tsq})
      + CASE WHEN titre ILIKE '%' || ${bind(escapeLike(q))} || '%' ESCAPE '\\' THEN 0.4 ELSE 0 END
      + CASE WHEN numero ILIKE '%' || ${bind(escapeLike(q))} || '%' ESCAPE '\\' THEN 0.6 ELSE 0 END
      + ${titleTerms}
      ${codeBoost}
      + similarity(lower(titre), lower(${qi})) * 0.3
    )`;
    orderSql = `rank DESC, "datePublication" DESC NULLS LAST, titre ASC`;
  }

  const sql = `
    SELECT id, type, numero, titre, resume, juridiction, matiere, source,
           "sourceUrl", statut, "dateAdoption", "datePublication", tags,
           count(*) OVER () AS total,
           ${rankSql} AS rank
    FROM legal_documents
    WHERE ${where.join(" AND ")} AND ${matchSql}
    ORDER BY ${orderSql}
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
  `;

  let rows: Record<string, any>[];
  try {
    rows = await prisma.$queryRawUnsafe<Record<string, any>[]>(sql, ...params);
  } catch (e) {
    // Fenêtre de migration : search_vector / immutable_unaccent pas
    // encore créés (legal-indexes.sql tourne en arrière-plan au boot).
    // Repli sur la recherche ILIKE/trigramme plutôt qu'une erreur 500.
    console.warn("legalSearchFts: repli sans FTS —", (e as Error).message?.slice(0, 200));
    const whereFb = legalSearchWhere({
      q: p.q, type: p.type, source: p.source, juridiction: p.juridiction,
      matiere: p.matiere, statut: p.statut, du: p.du, au: p.au,
    }) as never;
    const [items, total] = await Promise.all([
      prisma.legalDocument.findMany({
        where: whereFb,
        orderBy: [{ datePublication: { sort: "desc", nulls: "last" } }, { titre: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, type: true, numero: true, titre: true, resume: true,
          juridiction: true, matiere: true, source: true, sourceUrl: true,
          statut: true, dateAdoption: true, datePublication: true, tags: true,
        },
      }),
      prisma.legalDocument.count({ where: whereFb }),
    ]);
    return { items: items as LegalFtsItem[], total };
  }
  const total = rows.length ? Number(rows[0].total) : 0;
  return {
    total,
    items: rows.map(({ total: _t, rank: _r, ...d }) => d as LegalFtsItem),
  };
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
