import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { publicPrisma } from "@/lib/prisma";
import {
  LEGAL_TYPE_LABELS,
  LEGAL_MATIERE_LABELS,
  LEGAL_STATUT_LABELS,
  LEGAL_SOURCES,
  LEGAL_RELATION_LABELS,
} from "@/lib/legal";

export const dynamic = "force-dynamic";

function fmtDate(d: Date | null): string {
  return d ? new Date(d).toLocaleDateString("fr-FR") : "—";
}

export default async function LegalDocumentPage({
  params,
}: {
  params: { id: string };
}) {
  const doc = await publicPrisma.legalDocument.findFirst({
    where: { id: params.id, actif: true },
    include: {
      relationsFrom: {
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
      },
      relationsTo: {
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
      },
    },
  });
  if (!doc) notFound();

  const tags = Array.isArray(doc.tags) ? (doc.tags as string[]) : [];
  const source = LEGAL_SOURCES[doc.source];

  const meta: [string, ReactNode][] = [
    ["Type", LEGAL_TYPE_LABELS[doc.type] || doc.type],
    ["Numéro", doc.numero || "—"],
    ["Statut", LEGAL_STATUT_LABELS[doc.statut] || doc.statut],
    ["Juridiction", doc.juridiction || "—"],
    ["Matière", doc.matiere ? LEGAL_MATIERE_LABELS[doc.matiere] || doc.matiere : "—"],
    ["Langue", doc.langue],
    ["Adoption", fmtDate(doc.dateAdoption)],
    ["Publication", fmtDate(doc.datePublication)],
    [
      "Source",
      source?.url && doc.sourceUrl ? (
        <a
          href={doc.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="text-cabinet-700 hover:underline"
        >
          {source.nom} ↗
        </a>
      ) : (
        source?.nom || doc.source
      ),
    ],
  ];

  const relationRow = (
    rel: { type: string; note: string | null },
    target: { id: string; type: string; numero: string | null; titre: string; statut: string; datePublication: Date | null }
  ) => (
    <li key={rel.type + target.id} className="flex items-start gap-3 py-2">
      <span className="mt-0.5 w-28 shrink-0 rounded-full bg-cabinet-50 px-2 py-0.5 text-center text-xs font-medium text-cabinet-800">
        {LEGAL_RELATION_LABELS[rel.type] || rel.type}
      </span>
      <div>
        <Link
          href={`/cabinet/recherche-juridique/${target.id}`}
          className="font-medium text-cabinet-700 hover:underline"
        >
          {target.titre}
        </Link>
        <p className="text-xs text-gray-500">
          {LEGAL_TYPE_LABELS[target.type] || target.type}
          {target.numero ? ` · n° ${target.numero}` : ""}
          {` · ${LEGAL_STATUT_LABELS[target.statut] || target.statut}`}
          {` · ${fmtDate(target.datePublication)}`}
          {rel.note ? ` — ${rel.note}` : ""}
        </p>
      </div>
    </li>
  );

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/cabinet/recherche-juridique"
          className="text-sm text-cabinet-700 hover:underline"
        >
          ← Recherche juridique
        </Link>
        <h1 className="mt-2 text-2xl font-bold">{doc.titre}</h1>
        <div className="mt-2 flex flex-wrap gap-2">
          <span className="rounded-full bg-cabinet-100 px-2 py-0.5 text-xs font-medium text-cabinet-800">
            {LEGAL_TYPE_LABELS[doc.type] || doc.type}
          </span>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
            {LEGAL_STATUT_LABELS[doc.statut] || doc.statut}
          </span>
          {tags.map((t) => (
            <span key={t} className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
              {t}
            </span>
          ))}
        </div>
      </div>

      <div className="card grid grid-cols-2 gap-x-6 gap-y-3 p-5 text-sm sm:grid-cols-3">
        {meta.map(([label, value]) => (
          <div key={label}>
            <p className="text-xs font-medium uppercase tracking-wide text-gray-400">
              {label}
            </p>
            <p className="mt-0.5 text-gray-800">{value}</p>
          </div>
        ))}
      </div>

      {doc.resume && (
        <section className="card p-5">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Résumé
          </h2>
          <p className="whitespace-pre-wrap text-sm text-gray-700">{doc.resume}</p>
        </section>
      )}

      {doc.texte && (
        <section className="card p-5">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Texte intégral
          </h2>
          <div className="whitespace-pre-wrap text-sm leading-relaxed text-gray-700">
            {doc.texte}
          </div>
        </section>
      )}

      {(doc.relationsFrom.length > 0 || doc.relationsTo.length > 0) && (
        <section className="card p-5">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Textes liés
          </h2>
          <ul className="divide-y divide-gray-100">
            {doc.relationsFrom.map((r) => relationRow(r, r.related))}
            {doc.relationsTo.map((r) => (
              <li key={`in-${r.id}`} className="flex items-start gap-3 py-2">
                <span className="mt-0.5 w-28 shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-center text-xs font-medium text-gray-700">
                  {LEGAL_RELATION_LABELS[r.type] || r.type} par
                </span>
                <div>
                  <Link
                    href={`/cabinet/recherche-juridique/${r.document.id}`}
                    className="font-medium text-cabinet-700 hover:underline"
                  >
                    {r.document.titre}
                  </Link>
                  <p className="text-xs text-gray-500">
                    {LEGAL_TYPE_LABELS[r.document.type] || r.document.type}
                    {r.document.numero ? ` · n° ${r.document.numero}` : ""}
                    {` · ${fmtDate(r.document.datePublication)}`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {doc.sourceUrl && (
        <p className="text-sm">
          <a
            href={doc.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="text-cabinet-700 hover:underline"
          >
            Consulter la source officielle ↗
          </a>
        </p>
      )}
    </div>
  );
}
