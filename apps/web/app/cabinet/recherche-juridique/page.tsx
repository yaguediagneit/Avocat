import Link from "next/link";
import { publicPrisma } from "@/lib/prisma";
import {
  legalFacets,
  legalSearchWhere,
  legalSearchFts,
  LEGAL_TYPE_LABELS,
  LEGAL_MATIERE_LABELS,
  LEGAL_STATUT_LABELS,
  LEGAL_SOURCES,
} from "@/lib/legal";
import { LegalFilters } from "./legal-filters";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;

function fmtDate(d: Date | null): string {
  return d ? new Date(d).toLocaleDateString("fr-FR") : "—";
}

const TYPE_BADGE: Record<string, string> = {
  jurisprudence: "bg-amber-100 text-amber-800",
  loi: "bg-blue-100 text-blue-800",
  constitution: "bg-purple-100 text-purple-800",
  decision: "bg-emerald-100 text-emerald-800",
};

const STATUT_BADGE: Record<string, string> = {
  en_vigueur: "bg-emerald-50 text-emerald-700",
  modifie: "bg-amber-50 text-amber-700",
  abroge: "bg-red-50 text-red-700",
  remplace: "bg-gray-100 text-gray-600",
};

function hrefWith(params: Record<string, string | undefined>, overrides: Record<string, string | undefined> = {}) {
  const merged = { ...params, ...overrides };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) {
    if (v) sp.set(k, v);
  }
  const s = sp.toString();
  return `/cabinet/recherche-juridique${s ? `?${s}` : ""}`;
}

export default async function RechercheJuridiquePage({
  searchParams,
}: {
  searchParams: Record<string, string | undefined>;
}) {
  const q = (searchParams.q || "").trim();
  const page = Math.max(1, parseInt(searchParams.page || "1", 10) || 1);

  // Avec un terme de recherche : full-text PostgreSQL (racinisation
  // française, insensible aux accents, classé par pertinence).
  // Sans : listing filtré simple trié par date.
  const searchParamsForFts = {
    q: q || undefined,
    type: searchParams.type || undefined,
    source: searchParams.source || undefined,
    juridiction: searchParams.juridiction || undefined,
    matiere: searchParams.matiere || undefined,
    statut: searchParams.statut || undefined,
    du: searchParams.du || undefined,
    au: searchParams.au || undefined,
    page,
    pageSize: PAGE_SIZE,
  };

  const [result, facets] = await Promise.all([
    q
      ? legalSearchFts(publicPrisma, searchParamsForFts)
      : publicPrisma
          .legalDocument
          .findMany({
            where: legalSearchWhere(searchParamsForFts) as never,
            orderBy: [
              { datePublication: { sort: "desc", nulls: "last" } },
              { titre: "asc" },
            ],
            skip: (page - 1) * PAGE_SIZE,
            take: PAGE_SIZE,
            select: {
              id: true,
              type: true,
              numero: true,
              titre: true,
              resume: true,
              juridiction: true,
              matiere: true,
              source: true,
              statut: true,
              dateAdoption: true,
              datePublication: true,
            },
          })
          .then(async (rows) => ({
            items: rows,
            total: await publicPrisma.legalDocument.count({
              where: legalSearchWhere(searchParamsForFts) as never,
            }),
          })),
    legalFacets(publicPrisma, q || undefined),
  ]);
  const items = result.items;
  const total = result.total;

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const params: Record<string, string | undefined> = {
    q: q || undefined,
    type: searchParams.type,
    source: searchParams.source,
    juridiction: searchParams.juridiction,
    matiere: searchParams.matiere,
    statut: searchParams.statut,
    du: searchParams.du,
    au: searchParams.au,
  };

  // Options des listes déroulantes : facettes + libellés métier.
  const facetOptions = {
    type: facets.types.map((f) => ({
      value: f.value,
      label: `${LEGAL_TYPE_LABELS[f.value] || f.value} (${f.count})`,
    })),
    source: facets.sources.map((f) => ({
      value: f.value,
      label: `${LEGAL_SOURCES[f.value]?.nom || f.value} (${f.count})`,
    })),
    juridiction: facets.jurisdictions.map((f) => ({
      value: f.value,
      label: `${f.value} (${f.count})`,
    })),
    matiere: facets.matieres.map((f) => ({
      value: f.value,
      label: `${LEGAL_MATIERE_LABELS[f.value] || f.value} (${f.count})`,
    })),
    statut: facets.statuts.map((f) => ({
      value: f.value,
      label: `${LEGAL_STATUT_LABELS[f.value] || f.value} (${f.count})`,
    })),
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Recherche juridique</h1>
        <p className="mt-1 text-sm text-gray-500">
          Corpus partagé : lois, décrets, arrêtés, règlements, décisions et
          jurisprudence (SenLII, Primature, Conseil constitutionnel, Cour
          suprême, JURICAF, Assemblée nationale…).
        </p>
      </div>

      <LegalFilters
        q={q}
        values={{
          type: searchParams.type || "",
          source: searchParams.source || "",
          juridiction: searchParams.juridiction || "",
          matiere: searchParams.matiere || "",
          statut: searchParams.statut || "",
          du: searchParams.du || "",
          au: searchParams.au || "",
        }}
        options={facetOptions}
      />

      <p className="text-sm text-gray-500">
        {total} résultat{total > 1 ? "s" : ""}
        {total > PAGE_SIZE && ` — page ${current}/${pageCount}`}
      </p>

      {items.length === 0 ? (
        <div className="card py-12 text-center text-sm text-gray-500">
          Aucun texte ne correspond à la recherche.
          {q || Object.values(searchParams).some(Boolean)
            ? " Essayez d'élargir les critères ou de retirer certains filtres."
            : " Le corpus est vide : le superadmin peut l'alimenter depuis /superadmin/legal."}
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((d) => (
            <li key={d.id} className="card transition hover:border-cabinet-300">
              <Link href={`/cabinet/recherche-juridique/${d.id}`} className="block p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      TYPE_BADGE[d.type] || "bg-gray-100 text-gray-700"
                    }`}
                  >
                    {LEGAL_TYPE_LABELS[d.type] || d.type}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      STATUT_BADGE[d.statut] || "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {LEGAL_STATUT_LABELS[d.statut] || d.statut}
                  </span>
                  {d.numero && (
                    <span className="font-mono text-xs text-gray-500">n° {d.numero}</span>
                  )}
                </div>
                <h2 className="mt-2 font-semibold text-cabinet-900">{d.titre}</h2>
                {d.resume && (
                  <p className="mt-1 line-clamp-2 text-sm text-gray-600">{d.resume}</p>
                )}
                <p className="mt-2 text-xs text-gray-500">
                  {[
                    d.juridiction,
                    d.matiere ? (LEGAL_MATIERE_LABELS[d.matiere] || d.matiere) : null,
                    `Publication : ${fmtDate(d.datePublication)}`,
                    `Source : ${LEGAL_SOURCES[d.source]?.nom || d.source}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {pageCount > 1 && (
        <nav className="flex flex-wrap items-center justify-center gap-1 text-sm">
          {current > 1 && (
            <Link
              href={hrefWith(params, { page: String(current - 1) })}
              className="rounded border border-gray-200 px-3 py-1 hover:bg-gray-50"
            >
              ‹ Précédent
            </Link>
          )}
          {Array.from({ length: pageCount }, (_, i) => i + 1)
            .filter((n) => n === 1 || n === pageCount || Math.abs(n - current) <= 2)
            .map((n, idx, arr) => (
              <span key={n} className="flex items-center gap-1">
                {idx > 0 && arr[idx - 1] !== n - 1 && <span className="px-1">…</span>}
                <Link
                  href={hrefWith(params, { page: String(n) })}
                  className={`rounded border px-3 py-1 ${
                    n === current
                      ? "border-cabinet-600 bg-cabinet-600 text-white"
                      : "border-gray-200 hover:bg-gray-50"
                  }`}
                >
                  {n}
                </Link>
              </span>
            ))}
          {current < pageCount && (
            <Link
              href={hrefWith(params, { page: String(current + 1) })}
              className="rounded border border-gray-200 px-3 py-1 hover:bg-gray-50"
            >
              Suivant ›
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
