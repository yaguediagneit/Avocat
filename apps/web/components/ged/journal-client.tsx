"use client";

import React from "react";
import { Ic } from "./icons";

interface JournalItem {
  id: string; createdAt: string;
  utilisateur: string | null; email: string | null;
  action: string; actionLabel: string;
  objetType: string; objetId: string | null; objetNom: string | null;
  details: string | null; ipAddress: string | null;
  bad: boolean; warn: boolean;
}

function fmtDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString("fr-FR") + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

export function GedJournalClient({ items, total, page, pages, filters, users, actions, csvHref }: {
  items: JournalItem[];
  total: number; page: number; pages: number;
  filters: { from: string; to: string; user: string; action: string; type: string; ip: string; q: string };
  users: { id: string; nom: string }[];
  actions: Record<string, string>;
  csvHref: string;
}) {
  const qs = (over: Record<string, string | undefined>) => {
    const m: Record<string, string> = {
      from: filters.from, to: filters.to, user: filters.user,
      action: filters.action, type: filters.type, ip: filters.ip, q: filters.q, ...over,
    };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(m)) if (v) p.set(k, v);
    const s = p.toString();
    return `/cabinet/ged/journal${s ? "?" + s : ""}`;
  };

  return (
    <div className="ged-app">
      <div className="ged-flex-between ged-mb-3">
        <div>
          <h1 className="ged-h1" style={{ marginBottom: ".1rem" }}><Ic name="clipboard-list" /> Journal des accès GED</h1>
          <p className="ged-muted" style={{ margin: 0 }}>{total.toLocaleString("fr-FR")} entrée(s) — conservation 365 jours.</p>
        </div>
        <a className="ged-btn ged-btn-ghost" href={csvHref}><Ic name="file-csv" size={14} /> Exporter CSV</a>
      </div>

      {/* Filtres */}
      <form method="get" action="/cabinet/ged/journal" className="ged-card ged-mb-3">
        <div className="ged-grid-4">
          <div><label>Du</label><input type="date" name="from" className="ged-input ged-input-sm" defaultValue={filters.from} /></div>
          <div><label>Au</label><input type="date" name="to" className="ged-input ged-input-sm" defaultValue={filters.to} /></div>
          <div>
            <label>Utilisateur</label>
            <select name="user" className="ged-select ged-select-sm" defaultValue={filters.user}>
              <option value="">Tous</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.nom}</option>)}
            </select>
          </div>
          <div>
            <label>Action</label>
            <select name="action" className="ged-select ged-select-sm" defaultValue={filters.action}>
              <option value="">Toutes</option>
              {Object.entries(actions).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label>Type d'objet</label>
            <select name="type" className="ged-select ged-select-sm" defaultValue={filters.type}>
              <option value="">Tous</option>
              <option value="session">Session</option>
              <option value="dossier">Dossier</option>
              <option value="fichier">Fichier</option>
              <option value="theme">Thème</option>
              <option value="label">Label</option>
            </select>
          </div>
          <div><label>Recherche</label><input name="q" className="ged-input ged-input-sm" placeholder="Objet, détails…" defaultValue={filters.q} /></div>
          <div><label>Adresse IP</label><input name="ip" className="ged-input ged-input-sm" placeholder="ex : 192.168." defaultValue={filters.ip} /></div>
        </div>
        <div className="ged-flex ged-mt-3">
          <button className="ged-btn ged-btn-primary ged-btn-sm"><Ic name="search" size={13} /> Filtrer</button>
          <a href="/cabinet/ged/journal" className="ged-btn ged-btn-ghost ged-btn-sm">Réinitialiser</a>
        </div>
      </form>

      {/* Tableau */}
      <div className="ged-card p-0 ged-table-responsive">
        <table className="ged-table ged-jstack">
          <thead>
            <tr><th>Date / heure</th><th>Utilisateur</th><th>Action</th><th>Objet</th><th>Détails</th><th>IP</th></tr>
          </thead>
          <tbody>
            {!items.length && (
              <tr><td colSpan={6}><div className="ged-empty"><Ic name="inbox" />Aucune entrée dans le journal.</div></td></tr>
            )}
            {items.map((r) => (
              <tr key={r.id}>
                <td className="j-date" data-label="Date">{fmtDate(r.createdAt)}</td>
                <td data-label="Utilisateur">
                  {r.utilisateur || "—"}
                  {r.email && <div className="ged-muted ged-small">{r.email}</div>}
                </td>
                <td className="j-action" data-label="Action">
                  <span className={`ged-pill ${r.bad ? "is-bad" : r.warn ? "is-warn" : ""}`}>{r.actionLabel}</span>
                </td>
                <td data-label="Objet">
                  {r.objetNom || "—"}
                  {r.objetType && <div className="ged-muted ged-small">{r.objetType}{r.objetId ? ` #${r.objetId}` : ""}</div>}
                </td>
                <td data-label="Détails" className="ged-small">{r.details || "—"}</td>
                <td data-label="IP" className="ged-small">{r.ipAddress || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pages > 1 && (
        <nav className="ged-pagination">
          {Array.from({ length: pages }, (_, i) => i + 1)
            .filter((p) => p === 1 || p === pages || Math.abs(p - page) <= 2)
            .map((p, idx, arr) => (
              <React.Fragment key={p}>
                {idx > 0 && arr[idx - 1] !== p - 1 && <span>…</span>}
                <a href={qs({ page: p === 1 ? undefined : String(p) })} className={p === page ? "active" : ""}>{p}</a>
              </React.Fragment>
            ))}
        </nav>
      )}

      <p className="ged-muted ged-small ged-mt-3" style={{ marginBottom: 0 }}>
        <a href="/cabinet/ged" style={{ color: "inherit" }}><Ic name="arrow-counterclockwise" size={12} /> Retour à la GED</a>
      </p>
    </div>
  );
}
