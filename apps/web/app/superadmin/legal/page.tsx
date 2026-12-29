"use client";

import { useCallback, useEffect, useState } from "react";
import {
  LEGAL_TYPES,
  LEGAL_TYPE_LABELS,
  LEGAL_SOURCES,
  LEGAL_MATIERES,
  LEGAL_MATIERE_LABELS,
  LEGAL_STATUTS,
  LEGAL_STATUT_LABELS,
  LEGAL_RELATION_TYPES,
  LEGAL_RELATION_LABELS,
  LEGAL_LANGUAGES,
} from "@/lib/legal-shared";

interface Doc {
  id: string;
  type: string;
  numero: string | null;
  titre: string;
  resume: string | null;
  texte: string | null;
  juridiction: string | null;
  matiere: string | null;
  source: string;
  externalId: string | null;
  sourceUrl: string | null;
  statut: string;
  langue: string;
  dateAdoption: string | null;
  datePublication: string | null;
  tags: unknown;
  actif: boolean;
  updatedAt: string;
  _count?: { relationsFrom: number; relationsTo: number };
}

interface RelationRow {
  type: string;
  targetId: string;
  targetLabel: string;
}

interface DocDetail extends Doc {
  relationsFrom: {
    id: string;
    type: string;
    note: string | null;
    related: { id: string; titre: string; type: string; numero: string | null };
  }[];
  relationsTo: {
    id: string;
    type: string;
    note: string | null;
    document: { id: string; titre: string; type: string; numero: string | null };
  }[];
}

const EMPTY_FORM = {
  type: "loi",
  numero: "",
  titre: "",
  resume: "",
  texte: "",
  juridiction: "",
  matiere: "",
  source: "manuel",
  externalId: "",
  sourceUrl: "",
  statut: "inconnu",
  langue: "fr",
  dateAdoption: "",
  datePublication: "",
  tags: "",
  actif: true,
};

function fmtDate(d: string | null | undefined) {
  return d ? new Date(d).toLocaleDateString("fr-FR") : "—";
}

export default function SuperadminLegalPage() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [filterType, setFilterType] = useState("");
  const [filterSource, setFilterSource] = useState("");
  const [filterStatut, setFilterStatut] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const [editing, setEditing] = useState<DocDetail | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [relations, setRelations] = useState<RelationRow[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ take: "200" });
    if (q.trim()) params.set("q", q.trim());
    if (filterType) params.set("type", filterType);
    if (filterSource) params.set("source", filterSource);
    if (filterStatut) params.set("statut", filterStatut);
    try {
      const r = await fetch(`/api/superadmin/legal/documents?${params}`);
      const data = await r.json();
      setDocs(data.items || []);
      setTotal(data.total ?? 0);
    } catch {
      setMessage("Erreur de chargement");
    } finally {
      setLoading(false);
    }
  }, [q, filterType, filterSource, filterStatut]);

  useEffect(() => {
    const t = setTimeout(load, 300);
    return () => clearTimeout(t);
  }, [load]);

  const openCreate = () => {
    setForm({ ...EMPTY_FORM });
    setRelations([]);
    setEditing(null);
    setCreating(true);
  };

  const openEdit = async (d: Doc) => {
    try {
      const r = await fetch(`/api/superadmin/legal/documents/${d.id}`);
      const detail: DocDetail = await r.json();
      setForm({
        type: detail.type,
        numero: detail.numero || "",
        titre: detail.titre,
        resume: detail.resume || "",
        texte: detail.texte || "",
        juridiction: detail.juridiction || "",
        matiere: detail.matiere || "",
        source: detail.source,
        externalId: detail.externalId || "",
        sourceUrl: detail.sourceUrl || "",
        statut: detail.statut,
        langue: detail.langue,
        dateAdoption: detail.dateAdoption?.slice(0, 10) || "",
        datePublication: detail.datePublication?.slice(0, 10) || "",
        tags: Array.isArray(detail.tags) ? (detail.tags as string[]).join(", ") : "",
        actif: detail.actif,
      });
      setRelations(
        detail.relationsFrom.map((r) => ({
          type: r.type,
          targetId: r.related.id,
          targetLabel: `${r.related.titre}${r.related.numero ? ` (n° ${r.related.numero})` : ""}`,
        }))
      );
      setEditing(detail);
      setCreating(false);
    } catch {
      setMessage("Erreur de chargement du document");
    }
  };

  const closeModal = () => {
    setCreating(false);
    setEditing(null);
  };

  const set = (k: keyof typeof EMPTY_FORM, v: string | boolean) =>
    setForm((f) => ({ ...f, [k]: v }));

  const payload = () => ({
    type: form.type,
    numero: form.numero || null,
    titre: form.titre,
    resume: form.resume || null,
    texte: form.texte || null,
    juridiction: form.juridiction || null,
    matiere: form.matiere || null,
    source: form.source,
    externalId: form.externalId || null,
    sourceUrl: form.sourceUrl || null,
    statut: form.statut,
    langue: form.langue,
    dateAdoption: form.dateAdoption || null,
    datePublication: form.datePublication || null,
    tags: form.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    actif: form.actif,
    ...(editing || creating
      ? {
          relations: relations
            .filter((r) => r.targetId)
            .map((r) => ({ type: r.type, targetId: r.targetId })),
        }
      : {}),
  });

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const url = editing
        ? `/api/superadmin/legal/documents/${editing.id}`
        : "/api/superadmin/legal/documents";
      const r = await fetch(url, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload()),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        const fe = data.error?.fieldErrors as Record<string, string[]> | undefined;
        setMessage(fe ? Object.values(fe).flat()[0] : data.error?.message || data.error || "Erreur");
      } else {
        setMessage(editing ? "Document mis à jour." : "Document créé.");
        closeModal();
        load();
      }
    } catch {
      setMessage("Erreur réseau");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (d: Doc) => {
    if (!confirm(`Supprimer « ${d.titre} » ? Les relations associées seront aussi supprimées.`)) return;
    const r = await fetch(`/api/superadmin/legal/documents/${d.id}`, { method: "DELETE" });
    if (r.ok) {
      setDocs((prev) => prev.filter((x) => x.id !== d.id));
      setMessage("Document supprimé.");
    } else {
      setMessage("Erreur lors de la suppression");
    }
  };

  const toggleActif = async (d: Doc) => {
    const r = await fetch(`/api/superadmin/legal/documents/${d.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actif: !d.actif }),
    });
    if (r.ok) load();
  };

  const importFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const r = await fetch("/api/superadmin/legal/documents/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: text,
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMessage(data.error?.message || data.error || "Erreur d'import");
      } else {
        setMessage(
          `Import : ${data.created} créé(s), ${data.updated} mis à jour, ${data.relationsCreated} relation(s)` +
            (data.errors?.length ? ` — ${data.errors.length} erreur(s)` : "")
        );
        load();
      }
    } catch {
      setMessage("Erreur lors de l'import");
    } finally {
      e.target.value = "";
    }
  };

  const inputCls =
    "w-full rounded border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder-white/30";
  const labelCls = "mb-1 block text-xs text-white/60";

  const modalOpen = creating || editing;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Corpus juridique</h1>
          <p className="text-sm text-white/60">
            {total} document(s) — partagé entre tous les cabinets.
          </p>
        </div>
        <div className="flex gap-2">
          <label className="btn-secondary flex cursor-pointer items-center gap-2 text-sm">
            <span>Importer JSON</span>
            <input type="file" accept=".json,application/json" onChange={importFile} className="hidden" />
          </label>
          <button onClick={openCreate} className="btn-primary">
            + Nouveau document
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Rechercher (titre, numéro, texte…)"
          className={`${inputCls} min-w-64 flex-1`}
        />
        <select value={filterType} onChange={(e) => setFilterType(e.target.value)} className={inputCls}>
          <option value="" className="bg-[#1e1b4b]">Tous types</option>
          {LEGAL_TYPES.map((t) => (
            <option key={t} value={t} className="bg-[#1e1b4b]">{LEGAL_TYPE_LABELS[t]}</option>
          ))}
        </select>
        <select value={filterSource} onChange={(e) => setFilterSource(e.target.value)} className={inputCls}>
          <option value="" className="bg-[#1e1b4b]">Toutes sources</option>
          {Object.entries(LEGAL_SOURCES).map(([k, v]) => (
            <option key={k} value={k} className="bg-[#1e1b4b]">{v.nom}</option>
          ))}
        </select>
        <select value={filterStatut} onChange={(e) => setFilterStatut(e.target.value)} className={inputCls}>
          <option value="" className="bg-[#1e1b4b]">Tous statuts</option>
          {LEGAL_STATUTS.map((s) => (
            <option key={s} value={s} className="bg-[#1e1b4b]">{LEGAL_STATUT_LABELS[s]}</option>
          ))}
        </select>
      </div>

      {message && (
        <div className="rounded border border-purple-300/30 bg-purple-500/20 p-3 text-sm text-white">
          {message}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-white/10 bg-white/5 p-5">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/10 text-left text-xs font-semibold uppercase tracking-wider text-white/50">
              <th className="pb-3">Document</th>
              <th className="pb-3">Type</th>
              <th className="pb-3">Source</th>
              <th className="pb-3">Statut</th>
              <th className="pb-3">Publication</th>
              <th className="pb-3">Liens</th>
              <th className="pb-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={7} className="py-6 text-center text-white/50">Chargement…</td>
              </tr>
            )}
            {!loading && docs.length === 0 && (
              <tr>
                <td colSpan={7} className="py-6 text-center text-white/50">
                  Aucun document. Importez un JSON ou créez-en un.
                </td>
              </tr>
            )}
            {!loading &&
              docs.map((d) => (
                <tr key={d.id} className={`border-b border-white/5 last:border-0 ${d.actif ? "" : "opacity-50"}`}>
                  <td className="max-w-md py-3 pr-4">
                    <p className="font-medium">{d.titre}</p>
                    <p className="text-xs text-white/50">
                      {d.numero ? `n° ${d.numero}` : ""}
                      {d.juridiction ? ` · ${d.juridiction}` : ""}
                    </p>
                  </td>
                  <td className="py-3 text-white/70">{LEGAL_TYPE_LABELS[d.type] || d.type}</td>
                  <td className="py-3 text-white/70">{LEGAL_SOURCES[d.source]?.nom || d.source}</td>
                  <td className="py-3 text-white/70">{LEGAL_STATUT_LABELS[d.statut] || d.statut}</td>
                  <td className="py-3 text-white/70">{fmtDate(d.datePublication)}</td>
                  <td className="py-3 text-white/50">
                    {(d._count?.relationsFrom || 0) + (d._count?.relationsTo || 0) || "—"}
                  </td>
                  <td className="py-3">
                    <div className="flex items-center gap-3">
                      <button onClick={() => openEdit(d)} className="text-xs text-purple-300 hover:text-white">
                        Modifier
                      </button>
                      <button onClick={() => toggleActif(d)} className="text-xs text-white/60 hover:text-white">
                        {d.actif ? "Désactiver" : "Activer"}
                      </button>
                      <button onClick={() => remove(d)} className="text-xs text-red-400 hover:text-red-300">
                        Suppr.
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-white/10 bg-cabinet-900 p-6 shadow-xl">
            <h2 className="mb-4 text-lg font-semibold">
              {editing ? "Modifier le document" : "Nouveau document"}
            </h2>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelCls}>Type *</label>
                <select value={form.type} onChange={(e) => set("type", e.target.value)} className={inputCls}>
                  {LEGAL_TYPES.map((t) => (
                    <option key={t} value={t} className="bg-[#1e1b4b]">{LEGAL_TYPE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Source</label>
                <select value={form.source} onChange={(e) => set("source", e.target.value)} className={inputCls}>
                  {Object.entries(LEGAL_SOURCES).map(([k, v]) => (
                    <option key={k} value={k} className="bg-[#1e1b4b]">{v.nom}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Titre *</label>
                <input value={form.titre} onChange={(e) => set("titre", e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Numéro / référence</label>
                <input value={form.numero} onChange={(e) => set("numero", e.target.value)} placeholder="2001-03, 10/C/2026…" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Identifiant externe (source)</label>
                <input value={form.externalId} onChange={(e) => set("externalId", e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Juridiction / autorité</label>
                <input value={form.juridiction} onChange={(e) => set("juridiction", e.target.value)} placeholder="Sénégal, Cour suprême…" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Matière</label>
                <select value={form.matiere} onChange={(e) => set("matiere", e.target.value)} className={inputCls}>
                  <option value="" className="bg-[#1e1b4b]">—</option>
                  {LEGAL_MATIERES.map((m) => (
                    <option key={m} value={m} className="bg-[#1e1b4b]">{LEGAL_MATIERE_LABELS[m]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Statut</label>
                <select value={form.statut} onChange={(e) => set("statut", e.target.value)} className={inputCls}>
                  {LEGAL_STATUTS.map((s) => (
                    <option key={s} value={s} className="bg-[#1e1b4b]">{LEGAL_STATUT_LABELS[s]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Langue</label>
                <select value={form.langue} onChange={(e) => set("langue", e.target.value)} className={inputCls}>
                  {LEGAL_LANGUAGES.map((l) => (
                    <option key={l} value={l} className="bg-[#1e1b4b]">{l}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Date d'adoption</label>
                <input type="date" value={form.dateAdoption} onChange={(e) => set("dateAdoption", e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Date de publication</label>
                <input type="date" value={form.datePublication} onChange={(e) => set("datePublication", e.target.value)} className={inputCls} />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>URL source</label>
                <input value={form.sourceUrl} onChange={(e) => set("sourceUrl", e.target.value)} placeholder="https://…" className={inputCls} />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Tags (séparés par des virgules)</label>
                <input value={form.tags} onChange={(e) => set("tags", e.target.value)} placeholder="divorce, garde, OHADA…" className={inputCls} />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Résumé</label>
                <textarea value={form.resume} onChange={(e) => set("resume", e.target.value)} rows={3} className={inputCls} />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Texte intégral</label>
                <textarea value={form.texte} onChange={(e) => set("texte", e.target.value)} rows={8} className={inputCls} />
              </div>
            </div>

            {/* Relations */}
            <div className="mt-6 rounded-lg border border-white/10 p-4">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Textes liés</h3>
                <button
                  type="button"
                  onClick={() => setRelations((r) => [...r, { type: "cite", targetId: "", targetLabel: "" }])}
                  className="text-xs text-purple-300 hover:text-white"
                >
                  + Ajouter une relation
                </button>
              </div>
              {relations.length === 0 && (
                <p className="text-xs text-white/40">Aucune relation.</p>
              )}
              <div className="space-y-2">
                {relations.map((r, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <select
                      value={r.type}
                      onChange={(e) =>
                        setRelations((rs) => rs.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))
                      }
                      className={`${inputCls} w-36`}
                    >
                      {LEGAL_RELATION_TYPES.map((t) => (
                        <option key={t} value={t} className="bg-[#1e1b4b]">{LEGAL_RELATION_LABELS[t]}</option>
                      ))}
                    </select>
                    {r.targetId ? (
                      <span className="flex-1 truncate rounded border border-white/10 bg-white/5 px-3 py-2 text-sm text-white/80">
                        {r.targetLabel}
                      </span>
                    ) : (
                      <RelationPicker
                        onPick={(id, label) =>
                          setRelations((rs) => rs.map((x, j) => (j === i ? { ...x, targetId: id, targetLabel: label } : x)))
                        }
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => setRelations((rs) => rs.filter((_, j) => j !== i))}
                      className="text-xs text-red-400 hover:text-red-300"
                    >
                      Retirer
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <label className="mt-4 flex items-center gap-2 text-sm text-white/70">
              <input
                type="checkbox"
                checked={form.actif}
                onChange={(e) => set("actif", e.target.checked)}
              />
              Document actif (visible dans la recherche cabinet)
            </label>

            <div className="mt-6 flex justify-end gap-3">
              <button onClick={closeModal} className="rounded border border-white/10 px-4 py-2 text-sm text-white/70 hover:bg-white/5">
                Annuler
              </button>
              <button
                onClick={save}
                disabled={saving || !form.titre.trim()}
                className="rounded bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50"
              >
                {saving ? "Enregistrement…" : "Enregistrer"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/// Recherche d'un document du corpus pour cible de relation.
function RelationPicker({ onPick }: { onPick: (id: string, label: string) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: string; titre: string; numero: string | null }[]>([]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const r = await fetch(`/api/superadmin/legal/documents?take=8&q=${encodeURIComponent(q.trim())}`);
      const data = await r.json().catch(() => ({}));
      setResults((data.items || []).slice(0, 8));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="relative flex-1">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Rechercher le document cible…"
        className="w-full rounded border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder-white/30"
      />
      {results.length > 0 && (
        <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded border border-white/10 bg-cabinet-900 shadow-lg">
          {results.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(d.id, `${d.titre}${d.numero ? ` (n° ${d.numero})` : ""}`);
                  setQ("");
                  setResults([]);
                }}
                className="block w-full px-3 py-2 text-left text-sm text-white/80 hover:bg-white/10"
              >
                {d.titre}
                {d.numero && <span className="ml-2 text-xs text-white/40">n° {d.numero}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
