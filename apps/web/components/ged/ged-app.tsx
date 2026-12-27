"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { readCsrfCookie } from "@/lib/csrf";
import "./ged.css";
import { Ic } from "./icons";

// ─── Types (miroir de lib/ged-data.ts) ───

interface GedFolder {
  id: string; nom: string; parentId: string | null;
  statut: string; statutId: string | null; statutNom: string | null; statutCouleur: string | null;
  verrouille: boolean; createdBy: string; auteur: string;
  createdAt: string; deletedAt: string | null;
}
interface GedFileVersion { id: string; versionNumero: number; nomOriginal: string; taille: number; note: string | null; createdAt: string; auteur: string; }
interface GedFile {
  id: string; nomOriginal: string; nomAffichage: string; description: string | null;
  dossierId: string; dossierNom: string;
  themeId: string | null; themeNom: string | null; themeCouleur: string | null;
  taille: number; extension: string; preview: boolean; versionCourante: number;
  createdAt: string; auteur: string;
  labels: { id: string; nom: string; couleur: string }[];
  versions: GedFileVersion[];
  canWF: boolean; locked: boolean;
}
interface GedData {
  mode: "home" | "folder" | "search" | "trash";
  rights: { canW: boolean; canD: boolean; isAdmin: boolean; userId: string; roleLabel: string; canViewJournal: boolean };
  folders: GedFolder[];
  levels: Record<string, string>;
  sharedWithMe: string[];
  treeTotals: Record<string, { dossiers: number; fichiers: number }>;
  cur: string;
  curFolder: GedFolder | null;
  trail: { id: string; nom: string }[];
  subFolders: (GedFolder & { nbSous: number; nbFichiers: number })[];
  fileCounts: Record<string, number>;
  flt: { q: string; from: string; to: string; dossier: string; sub: boolean; theme: string; labels: string[]; user: string; statut: string };
  files: GedFile[];
  totalFiles: number; page: number; pages: number; sort: string;
  themes: { id: string; nom: string; couleur: string }[];
  labels: { id: string; nom: string; couleur: string }[];
  statuts: { id: string; nom: string; couleur: string; base: string }[];
  users: { id: string; nom: string; roleNom: string; estAdmin: boolean; actif: boolean }[];
  home: {
    stats: { en_cours: number; complet: number; fichiers: number; espace: number };
    recent: GedFile[];
    viewed: { id: string; nom: string; statut: string; vu: string }[];
    months: [string, number][];
    byTheme: { nom: string; couleur: string; n: number }[];
  } | null;
  trash: {
    folders: { id: string; nom: string; statut: string; statutNom: string | null; statutCouleur: string | null; verrouille: boolean; createdBy: string; deletedAt: string; deletedBy: string | null; par: string; peutRestaurer: boolean }[];
    files: { id: string; nomAffichage: string; extension: string; dossierId: string; dossierNom: string; deletedAt: string; deletedBy: string | null; par: string; peutRestaurer: boolean }[];
  };
  shareRows: { userId: string; sharedBy: string; nom: string; par: string }[];
  shareCandidates: { id: string; nom: string }[];
  accRows: Record<string, string>;
  accUsers: { id: string; nom: string; roleNom: string }[];
  folderOpts: { id: string; label: string }[];
  editOpts: { id: string; label: string }[];
  canWHere: boolean;
  canManageAcc: boolean;
  maxSize: number;
}

// ─── Helpers ───

function fmtSize(b: number): string {
  if (b < 1024) return `${b} o`;
  if (b < 1048576) return `${Math.round(b / 1024)} Ko`;
  return `${(b / 1048576).toFixed(1).replace(".", ",")} Mo`;
}
function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("fr-FR") + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}
function fmtDateOnly(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR");
}
function fileIcon(ext: string): [string, string, string] {
  const e = ext.toLowerCase();
  if (e === "pdf") return ["file-text", "#dc2626", "#fee2e2"];
  if (["doc", "docx"].includes(e)) return ["file-text", "#2563eb", "#dbeafe"];
  if (["xls", "xlsx"].includes(e)) return ["file-spreadsheet", "#16a34a", "#dcfce7"];
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(e)) return ["image", "#7c3aed", "#ede9fe"];
  return ["file", "#64748b", "#e2e8f0"];
}

function statutPill(f: { statut: string; statutNom?: string | null; statutCouleur?: string | null; verrouille: boolean }, opts: { detail?: boolean; vide?: boolean } = {}) {
  if (opts.vide) {
    return <span className="ged-pill is-vide"><Ic name="inbox" size={11} /> Vide</span>;
  }
  const done = f.statut === "complet";
  const lock = opts.detail && f.verrouille;
  if (f.statutNom && f.statutCouleur && /^#[0-9a-fA-F]{6}$/.test(f.statutCouleur)) {
    const c = f.statutCouleur;
    return (
      <span className="ged-pill" style={{ background: c + "26", color: c }}>
        {lock && <Ic name="lock" size={10} />} {f.statutNom}{lock ? " · verrouillé" : ""}
      </span>
    );
  }
  if (!opts.detail) {
    return <span className={`ged-pill ${done ? "is-ok" : "is-encours"}`}>{done ? "Complet" : "En cours"}</span>;
  }
  return (
    <span className={`ged-pill ${done ? "is-ok" : "is-encours"}`}>
      <Ic name={lock ? "lock" : "check-circle"} size={10} /> {done ? `Complet${lock ? " · verrouillé" : ""}` : "En cours"}
    </span>
  );
}

// ─── Modal générique ───

function Modal({ id, title, onClose, children, footer, size }: {
  id: string; title: React.ReactNode; onClose: () => void;
  children: React.ReactNode; footer?: React.ReactNode; size?: "lg" | "xl";
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="ged-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`ged-modal ${size || ""}`} role="dialog" aria-modal="true">
        <div className="ged-modal-header">
          <h5 className="ged-modal-title">{title}</h5>
          <button type="button" className="ged-modal-close" onClick={onClose} aria-label="Fermer">×</button>
        </div>
        <div className="ged-modal-body">{children}</div>
        {footer && <div className="ged-modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

// ─── Arbre des dossiers ───

function GedTree({ folders, cur, trailIds, totals, sharedWithMe }: {
  folders: GedFolder[]; cur: string; trailIds: string[];
  totals: Record<string, { dossiers: number; fichiers: number }>;
  sharedWithMe: string[];
}) {
  const map = useMemo(() => {
    const m = new Map<string, GedFolder[]>();
    for (const f of folders) {
      const k = f.parentId || "";
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(f);
    }
    return m;
  }, [folders]);

  const renderLevel = (parent: string): React.ReactNode => {
    const list = map.get(parent) || [];
    return (
      <ul>
        {list.map((f) => {
          const kids = map.get(f.id) || [];
          const t = totals[f.id] || { dossiers: 0, fichiers: 0 };
          const vide = t.fichiers === 0;
          const iconName = vide ? "inbox" : f.statut === "complet" ? (f.verrouille ? "lock" : "check-circle") : "folder";
          const iconCls = vide ? "tree-ic-vide" : f.statut === "complet" && !vide ? "tree-ic-done" : "";
          const link = (
            <a className={`tree-link${f.id === cur ? " is-active" : ""}`} href={`/cabinet/ged?dossier=${f.id}`} title={f.nom}>
              <Ic name={iconName} size={15} className={iconCls} />
              <span>{f.nom}{sharedWithMe.includes(f.id) && <Ic name="users" size={11} fill={false} style={{ marginLeft: 4, verticalAlign: -1 }} />}</span>
              <small className="tree-cnt">{t.dossiers} doss. · {t.fichiers} fich.</small>
            </a>
          );
          if (kids.length) {
            return (
              <li key={f.id}>
                <details open={trailIds.includes(f.id) || undefined}>
                  <summary>{link}</summary>
                  {renderLevel(f.id)}
                </details>
              </li>
            );
          }
          return <li key={f.id} className="leaf">{link}</li>;
        })}
      </ul>
    );
  };
  return <>{renderLevel("")}</>;
}

// Descendants (inclus) d'un dossier — pour exclure les cibles de déplacement/copie.
function descendantsOf(folders: GedFolder[], id: string): Set<string> {
  const kids = new Map<string, string[]>();
  for (const f of folders) {
    const k = f.parentId || "";
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k)!.push(f.id);
  }
  const out = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const c of kids.get(cur) || []) {
      if (!out.has(c)) { out.add(c); stack.push(c); }
    }
  }
  return out;
}

// ─── Composant principal ───

export function GedApp({ data, params }: { data: GedData; params: Record<string, string> }) {
  const router = useRouter();
  const { rights } = data;
  const canW = rights.canW;

  // Thème clair/sombre (persisté comme dans le PHP)
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem("ged-theme") ||
      (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    setDark(saved === "dark");
  }, []);
  const toggleTheme = () => {
    setDark((d) => {
      const next = !d;
      localStorage.setItem("ged-theme", next ? "dark" : "light");
      return next;
    });
  };

  // Messages flash
  const [flash, setFlash] = useState<{ msg: string; type: "success" | "danger" | "warning" } | null>(null);

  // Modale courante + contexte fichier
  const [modal, setModal] = useState<string | null>(null);
  const [fileCtx, setFileCtx] = useState<GedFile | null>(null);
  const closeModal = useCallback(() => setModal(null), []);

  // Filet de sécurité : les actions passent par fetch (CSRF géré par csrf-provider).
  const postAction = useCallback(async (payload: Record<string, unknown>): Promise<boolean> => {
    try {
      const res = await fetch("/api/ged/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const r = await res.json().catch(() => ({ ok: false, error: "Réponse invalide." }));
      if (r.ok) {
        setFlash({ msg: r.message || "Action effectuée.", type: "success" });
        router.refresh();
        return true;
      }
      setFlash({ msg: r.error || "Erreur.", type: "danger" });
      return false;
    } catch {
      setFlash({ msg: "Erreur réseau.", type: "danger" });
      return false;
    }
  }, [router]);

  // Confirmation de suppression par code aléatoire (port du modal PHP)
  const [delConfirm, setDelConfirm] = useState<{ msg: string; cb: () => void } | null>(null);
  const [delCode, setDelCode] = useState("");
  const [delExpected, setDelExpected] = useState("");
  const [delErr, setDelErr] = useState(false);
  const askDelete = useCallback((msg: string, cb: () => void) => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    setDelExpected(code);
    setDelCode("");
    setDelErr(false);
    setDelConfirm({ msg, cb });
  }, []);
  const delOk = delCode.trim().toUpperCase() === delExpected;
  const confirmDelete = () => {
    if (!delOk) { setDelErr(true); return; }
    const cb = delConfirm?.cb;
    setDelConfirm(null);
    cb?.();
  };

  // ── Soumission des formulaires d'actions ──
  const submitForm = (e: React.FormEvent<HTMLFormElement>, actionPayload?: Record<string, unknown>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const payload: Record<string, unknown> = { ...(actionPayload || {}) };
    fd.forEach((v, k) => { payload[k] = String(v); });
    void postAction(payload).then((ok) => { if (ok) closeModal(); });
  };

  // ── Upload (XHR pour la progression, comme le PHP) ──
  const [upload, setUpload] = useState<{
    mode: "new" | "version"; fid?: string;
    queue: { file: File; err?: string; state: "" | "ok" | "ko"; msg?: string }[];
    progress: number; sending: boolean;
  }>({ mode: "new", queue: [], progress: 0, sending: false });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const camInputRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const openUpload = (mode: "new" | "version", f?: GedFile) => {
    setUpload({ mode, fid: f?.id, queue: [], progress: 0, sending: false });
    setModal("upload");
  };
  const addFiles = (list: FileList | File[]) => {
    const arr = Array.from(list);
    const EXTS = ["pdf", "doc", "docx", "xls", "xlsx", "jpg", "jpeg", "png", "gif", "webp"];
    const items = arr.map((file) => {
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      let err = "";
      if (!EXTS.includes(ext)) err = "Type non autorisé";
      else if (file.size > data.maxSize) err = "Trop volumineux";
      else if (!file.size) err = "Vide";
      return { file, err, state: "" as const };
    });
    setUpload((u) => ({
      ...u,
      queue: u.mode === "version" ? items.slice(0, 1) : [...u.queue.filter((q) => q.state !== "ok"), ...items],
    }));
  };

  const sendUpload = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    fd.delete("files[]");
    const pending = upload.queue.filter((q) => !q.err && q.state !== "ok");
    if (!pending.length) return;
    for (const q of pending) fd.append("files[]", q.file);
    setUpload((u) => ({ ...u, sending: true, progress: 0 }));
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) setUpload((u) => ({ ...u, progress: Math.round((ev.loaded / ev.total) * 100) }));
    };
    xhr.onload = () => {
      let r: any;
      try { r = JSON.parse(xhr.responseText); } catch { r = { ok: false, error: "Réponse serveur invalide." }; }
      setUpload((u) => {
        const queue = u.queue.map((q) => ({ ...q }));
        if (r.results) {
          r.results.forEach((res: any, i: number) => {
            const q = pending[i];
            if (!q) return;
            const qi = queue.indexOf(q);
            if (qi >= 0) { queue[qi].state = res.ok ? "ok" : "ko"; queue[qi].msg = res.ok ? "Envoyé" : res.error; }
          });
        } else {
          for (const q of pending) { const qi = queue.indexOf(q); if (qi >= 0) { queue[qi].state = "ko"; queue[qi].msg = r.error || "Erreur"; } }
        }
        return { ...u, queue, sending: false, progress: 100 };
      });
      if (r.ok) {
        setFlash({ msg: "Envoi terminé.", type: "success" });
        setTimeout(() => { closeModal(); router.refresh(); }, 700);
      }
    };
    xhr.onerror = () => {
      setUpload((u) => ({
        ...u, sending: false,
        queue: u.queue.map((q) => pending.includes(q) ? { ...q, state: "ko" as const, msg: "Erreur réseau" } : q),
      }));
    };
    xhr.open("POST", "/api/ged/upload");
    // XHR n'est pas couvert par le patch fetch du CSRF : poser l'en-tête manuellement.
    const csrf = readCsrfCookie();
    if (csrf) xhr.setRequestHeader("x-csrf-token", csrf);
    xhr.send(fd);
  };

  // ── Impression d'un fichier (iframe cachée) ──
  const printFile = (f: GedFile) => {
    const url = `/api/ged/file/${f.id}/content?mode=view`;
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(iframe);
    const cleanup = () => iframe.parentNode?.removeChild(iframe);
    iframe.onload = () => {
      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
          setTimeout(cleanup, 120000);
        } catch { cleanup(); window.open(url, "_blank"); }
      }, 600);
    };
    iframe.onerror = () => { cleanup(); window.open(url, "_blank"); };
    iframe.src = url;
  };

  // ── Construction des liens (fusion avec les params courants) ──
  const href = useCallback((over: Record<string, string | undefined>) => {
    const merged: Record<string, string> = { ...params };
    for (const [k, v] of Object.entries(over)) {
      if (v === undefined || v === "") delete merged[k];
      else merged[k] = v;
    }
    const qs = new URLSearchParams();
    let labels: string[] = params["labels[]"] ? params["labels[]"].split(",") : [];
    for (const [k, v] of Object.entries(merged)) {
      if (k === "labels[]") {
        if (v === "") labels = [];
        continue;
      }
      qs.set(k, v);
    }
    if (over["labels[]"] !== undefined && over["labels[]"] !== "") {
      labels = [over["labels[]"] as string];
    }
    for (const l of labels.filter(Boolean)) qs.append("labels[]", l);
    const s = qs.toString();
    return `/cabinet/ged${s ? "?" + s : ""}`;
  }, [params]);

  // ── Arbre : construction hiérarchique ──
  const trailIds = data.trail.map((t) => t.id);
  const sharedSet = new Set(data.sharedWithMe);

  const mode = data.mode;
  const curFolder = data.curFolder;
  const flt = data.flt;
  // Options de destination pour déplacer/copier le dossier courant (hors lui-même et ses descendants)
  const folderMoveOpts = curFolder
    ? data.editOpts.filter((o) => !descendantsOf(data.folders, curFolder.id).has(o.id))
    : data.editOpts;

  // Options des selects (exclure valeurs vides)

  return (
    <div className={`ged-app${dark ? " dark" : ""}`}>
      {flash && (
        <div className={`ged-flash ${flash.type}`}>
          <span>{flash.msg}</span>
          <button onClick={() => setFlash(null)} aria-label="Fermer">×</button>
        </div>
      )}

      <div className="ged-topline">
        <div>
          <h1 className="ged-h1" style={{ margin: 0 }}>Gestion Électronique de Documents</h1>
          <div className="ged-muted ged-small">(Bibliothèque)</div>
        </div>
      </div>

      {/* Barre d'outils */}
      <div className="ged-bar">
        <form className="ged-search" method="get" action="/cabinet/ged" role="search">
          <Ic name="search" size={16} />
          <input type="search" name="q" className="ged-input" placeholder="Rechercher un document, une description, un label…" defaultValue={flt.q} aria-label="Recherche globale" />
        </form>
        {canW && (
          <>
            <button type="button" className="ged-btn ged-btn-blue" onClick={() => setModal("folder")}><Ic name="folder-plus" /> <span className="d-none d-sm-inline"> Nouveau dossier</span></button>
            <button type="button" className="ged-btn ged-btn-primary" onClick={() => openUpload("new")}><Ic name="cloud-upload" /> <span className="d-none d-sm-inline"> Uploader</span></button>
          </>
        )}
        {rights.canViewJournal && <a className="ged-btn ged-btn-ghost" href="/cabinet/ged/journal" title="Journal des accès"><Ic name="clipboard-list" /></a>}
        <a className="ged-btn ged-btn-ghost" href={href({ view: "trash", dossier: undefined, page: undefined, s: undefined, q: undefined, fdossier: undefined, theme: undefined, user: undefined, statut: undefined, from: undefined, to: undefined, sub: undefined, "labels[]": undefined, o: undefined, sort: undefined })} title="Corbeille"><Ic name="trash" /></a>
        <button type="button" className="ged-btn ged-btn-ghost" onClick={toggleTheme} title="Mode clair / sombre" aria-label="Basculer le thème"><Ic name={dark ? "sun" : "moon"} /></button>
      </div>

      <div className="ged-layout">
        {/* Arborescence */}
        <aside className="ged-card ged-tree">
          <button className="ged-btn ged-btn-ghost ged-btn-block d-lg-none ged-flex-between" type="button"
            onClick={(e) => {
              const body = document.getElementById("gedTreeBody");
              if (body) body.classList.toggle("d-none");
            }}>
            <span><Ic name="diagram-3" /> Arborescence{curFolder ? ` · ${curFolder.nom}` : ""}</span>
            <Ic name="chevron-down" size={14} />
          </button>
          <div id="gedTreeBody" className="mt-2 mt-lg-0">
            <div className="ged-flex-between ged-mb-2">
              <h2 className="ged-h2">Arborescence</h2>
              <span className="ged-pill">{rights.roleLabel}</span>
            </div>
            <a className={`tree-link${!data.cur && mode === "home" ? " is-active" : ""} ged-mb-1`} href="/cabinet/ged">
              <Ic name="layout-grid" size={15} /><span>Tableau de bord</span>
            </a>
            <GedTree folders={data.folders} cur={data.cur} trailIds={trailIds} totals={data.treeTotals} sharedWithMe={data.sharedWithMe} />
            {!data.folders.length && <p className="ged-muted ged-small mt-2 mb-0">Aucun dossier pour l'instant.</p>}
          </div>
        </aside>

        <main style={{ minWidth: 0 }}>
          {/* ── Accueil ── */}
          {mode === "home" && data.home && (
            <>
              <div className="ged-grid-4 ged-mb-3 ged-reveal">
                {([
                  ["En cours", data.home.stats.en_cours, "hourglass", "var(--g-warn)", "dossiers"],
                  ["Complets", data.home.stats.complet, "check-circle", "var(--g-ok)", "dossiers"],
                  ["Fichiers", data.home.stats.fichiers.toLocaleString("fr-FR"), "files", "var(--g-accent)", "documents"],
                  ["Espace utilisé", fmtSize(data.home.stats.espace), "hard-drive", "var(--g-muted)", "stockage"],
                ] as [string, string | number, string, string, string][]).map(([l, v, ic, col, sub]) => (
                  <div key={l} className="ged-card ged-stat">
                    <Ic name={ic} style={{ color: col }} />
                    <b>{v}</b>
                    <span className="ged-muted">{l} · {sub}</span>
                  </div>
                ))}
              </div>

            </>
          )}

          {/* ── En-tête dossier + sous-dossiers (masqué sur l'accueil) ── */}
          {mode === "folder" && curFolder && (
            <div className="ged-card ged-mb-3 ged-reveal">
              <div className="ged-crumbs">
                    <a href="/cabinet/ged"><Ic name="house" size={13} /> GED</a>
                    {data.trail.map((t) => (
                      <React.Fragment key={t.id}>
                        {" "}<Ic name="chevron-right" size={11} className="ged-muted" />{" "}
                        <a href={href({ dossier: t.id, page: undefined })}>{t.nom}</a>
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="ged-flex-between">
                    <div className="ged-flex">
                      <h1 className="ged-h1" style={{ margin: 0 }}>{curFolder.nom}</h1>
                      {statutPill(curFolder, { detail: true, vide: (data.treeTotals[curFolder.id]?.fichiers || 0) === 0 })}
                    </div>
                    <div className="ged-flex">
                      {canW && !data.canWHere && <span className="ged-pill is-warn"><Ic name="eye" size={11} /> Lecture seule</span>}
                      {canW && data.canWHere && (() => {
                        const nbHere = data.fileCounts[curFolder.id] || 0;
                        const nbKids = data.subFolders.length;
                        const empty = nbHere === 0 && nbKids === 0;
                        const whyNot = !rights.canD ? "Vous n'avez pas le droit de supprimer."
                          : nbHere ? `Supprimez d'abord les ${nbHere} fichier(s) de ce dossier.`
                          : nbKids ? "Supprimez d'abord ses sous-dossiers." : "";
                        return (
                          <>
                            {empty && rights.canD ? (
                              <button className="ged-btn ged-btn-red ged-btn-sm" onClick={() => askDelete("Supprimer ce dossier vide ?", () => void postAction({ action: "folder_trash", id: curFolder.id }))}>
                                <Ic name="trash" size={14} /> Supprimer le dossier
                              </button>
                            ) : (
                              <span title={whyNot}><button className="ged-btn ged-btn-red ged-btn-sm" disabled style={{ opacity: .55 }}><Ic name="trash" size={14} /> Supprimer le dossier</button></span>
                            )}
                            <FolderActionsMenu data={data} onAction={(a) => {
                              if (a === "rename") setModal("rename");
                              else if (a === "move") setModal("moveFolder");
                              else if (a === "copy") setModal("copyFolder");
                              else if (a === "status") setModal("status");
                              else if (a === "share") setModal("share");
                              else if (a === "access") setModal("access");
                              else if (a === "delete") askDelete("Supprimer ce dossier vide ?", () => void postAction({ action: "folder_trash", id: curFolder.id }));
                            }} />
                          </>
                        );
                      })()}
                    </div>
                  </div>

              {data.subFolders.length > 0 && (
                <div className="ged-grid-2" style={{ marginTop: ".5rem" }}>
                  {data.subFolders.map((sf) => (
                    <a key={sf.id} className={`ged-fold${sf.nbFichiers === 0 ? " is-vide" : ""}`} href={href({ dossier: sf.id, page: undefined })} title={sf.nom}>
                      <Ic name={sf.nbFichiers === 0 ? "inbox" : "folder"} className={sf.nbFichiers === 0 ? "fold-ic-vide" : ""} fill={sf.nbFichiers > 0} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {sf.nom}{sharedSet.has(sf.id) && <Ic name="users" size={12} fill={false} style={{ marginLeft: 4, verticalAlign: -1 }} />}
                        </div>
                        <small><Ic name="files" size={11} /> {sf.nbFichiers} fichier{sf.nbFichiers > 1 ? "s" : ""} · {sf.nbSous} sous-dossier{sf.nbSous > 1 ? "s" : ""}</small>
                      </div>
                      {statutPill(sf, { vide: sf.nbFichiers === 0 })}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {mode === "search" && (
            <div className="ged-card ged-mb-3">
              <h1 className="ged-h1" style={{ marginBottom: ".1rem" }}>Résultats de recherche</h1>
              <p className="ged-muted" style={{ margin: 0 }}>{data.totalFiles.toLocaleString("fr-FR")} fichier(s) trouvé(s)</p>
            </div>
          )}

          {/* ── Recherche multicritère ── */}
          {(mode === "home" || mode === "folder" || mode === "search") && (
            <details className="ged-card ged-filter-box ged-mb-3" open={mode === "search" || undefined}>
              <summary><Ic name="sliders-horizontal" /> Recherche multicritère <span className="ged-muted" style={{ fontWeight: 400 }}>— période, dossier, thème, labels, auteur, statut</span></summary>
              <form method="get" action="/cabinet/ged" className="ged-mt-3">
                <input type="hidden" name="s" value="1" />
                <div className="ged-grid-4">
                  <div className="ged-col-6">
                    <label>Nom / description</label>
                    <input name="q" className="ged-input ged-input-sm" defaultValue={flt.q} />
                  </div>
                  <div><label>Uploadé du</label><input type="date" name="from" className="ged-input ged-input-sm" defaultValue={flt.from} /></div>
                  <div><label>au</label><input type="date" name="to" className="ged-input ged-input-sm" defaultValue={flt.to} /></div>
                  <div className="ged-col-6">
                    <label>Dossier</label>
                    <select name="fdossier" className="ged-select ged-select-sm" defaultValue={flt.dossier}>
                      <option value="">Tous les dossiers</option>
                      {data.folderOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                    <div className="ged-check ged-mt-2">
                      <input type="checkbox" name="sub" value="1" id="fsub" defaultChecked={flt.sub} />
                      <label htmlFor="fsub" style={{ margin: 0, textTransform: "none", fontWeight: 400 }}>Inclure les sous-dossiers</label>
                    </div>
                  </div>
                  <div>
                    <label>Thème</label>
                    <select name="theme" className="ged-select ged-select-sm" defaultValue={flt.theme}>
                      <option value="">Tous</option>
                      {data.themes.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}
                    </select>
                  </div>
                  <div>
                    <label>Uploadé par</label>
                    <select name="user" className="ged-select ged-select-sm" defaultValue={flt.user}>
                      <option value="">Tous</option>
                      {data.users.map((u) => <option key={u.id} value={u.id}>{u.nom}</option>)}
                    </select>
                  </div>
                  <div>
                    <label>Statut du dossier</label>
                    <select name="statut" className="ged-select ged-select-sm" defaultValue={flt.statut}>
                      <option value="">Tous</option>
                      <option value="en_cours">En cours</option>
                      <option value="complet">Complet</option>
                    </select>
                  </div>
                  <div className="ged-col-6">
                    <label>Labels (tous requis)</label>
                    <select name="labels[]" multiple className="ged-select ged-select-sm" size={3} defaultValue={flt.labels}>
                      {data.labels.map((l) => <option key={l.id} value={l.id}>{l.nom}</option>)}
                    </select>
                  </div>
                </div>
                <div className="ged-flex ged-mt-3">
                  <button className="ged-btn ged-btn-primary ged-btn-sm"><Ic name="search" size={13} /> Rechercher</button>
                  <a href="/cabinet/ged" className="ged-btn ged-btn-ghost ged-btn-sm">Réinitialiser</a>
                </div>
              </form>
            </details>
          )}

          {/* ── Tableau des fichiers ── */}
          {mode !== "home" && (
            <>
              <div className="ged-card p-0 ged-table-responsive ged-reveal">
                <div className="ged-flex-between" style={{ padding: ".8rem 1rem .4rem" }}>
                  <h2 className="ged-h2" style={{ margin: 0 }}>{mode === "folder" ? "Fichiers du dossier" : "Fichiers"} ({data.totalFiles.toLocaleString("fr-FR")})</h2>
                  <div className="ged-flex">
                    {([["date", "Récents"], ["nom", "Nom"], ["taille", "Taille"]] as [string, string][]).map(([k, l]) => (
                      <a key={k} className={`ged-btn ged-btn-ghost ged-btn-sm${data.sort === k ? "" : ""}`} style={data.sort === k ? { fontWeight: 700 } : undefined}
                        href={href({ o: k === "date" ? undefined : k, sort: undefined, page: undefined, s: params.s, q: params.q })}>
                        {l}
                      </a>
                    ))}
                  </div>
                </div>
                <table className="ged-table ged-stack">
                  <thead>
                    <tr><th>Document</th><th className="d-none d-md-table-cell">Thème / labels</th><th className="d-none d-lg-table-cell">Ajouté</th><th>Taille</th><th className="text-end">Actions</th></tr>
                  </thead>
                  <tbody>
                    {!data.files.length && (
                      <tr><td colSpan={5}>
                        <div className="ged-empty"><Ic name="file-text" />Aucun fichier{mode === "folder" && data.canWHere ? " — glissez-déposez vos documents via « Uploader »" : ""}.</div>
                      </td></tr>
                    )}
                    {data.files.map((f) => {
                      const [ic, col, bg] = fileIcon(f.extension);
                      return (
                        <tr key={f.id} data-file-id={f.id}>
                          <td>
                            <div className="ged-flex">
                              <div className="ged-ico" style={{ background: bg }}><Ic name={ic} style={{ color: col }} /></div>
                              <div style={{ minWidth: 0 }}>
                                <div className="ged-file-name">
                                  {f.nomAffichage}{" "}
                                  {f.versionCourante > 1 && <span className="ged-pill" style={{ fontSize: ".62rem" }}>v{f.versionCourante}</span>}
                                </div>
                                <div className="ged-muted ged-small">
                                  {f.extension.toUpperCase()}
                                  {mode === "search" && <> · <a href={href({ dossier: f.dossierId, page: undefined, s: undefined, q: undefined })} style={{ color: "inherit" }}>{f.dossierNom}</a></>}
                                  {f.description ? ` · ${f.description.slice(0, 70)}${f.description.length > 70 ? "…" : ""}` : ""}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="d-none d-md-table-cell">
                            {f.themeNom && <span className="ged-chip" style={{ background: f.themeCouleur || "#64748b" }}>{f.themeNom}</span>}
                            {f.labels.map((l) => <span key={l.id} className="ged-chip" style={{ background: l.couleur, opacity: .85 }}>#{l.nom}</span>)}
                          </td>
                          <td className="d-none d-lg-table-cell ged-small" style={{ whiteSpace: "nowrap" }}>
                            {fmtDateOnly(f.createdAt)}
                            <div className="ged-muted">{f.auteur}</div>
                          </td>
                          <td className="ged-small" style={{ whiteSpace: "nowrap" }}>{fmtSize(f.taille)}</td>
                          <td className="ged-actions-cell">
                            <button className="ged-btn ged-btn-ghost ged-btn-sm" title="Aperçu" onClick={() => { setFileCtx(f); setModal("preview"); }}><Ic name="eye" /></button>
                            <a className="ged-btn ged-btn-ghost ged-btn-sm" href={`/api/ged/file/${f.id}/content?mode=download`} title="Télécharger"><Ic name="download" /></a>
                            {rights.canD && f.canWF && !f.locked && (
                              <button className="ged-btn ged-btn-ghost ged-btn-red-ghost ged-btn-sm" title="Supprimer"
                                onClick={() => askDelete(`Envoyer « ${f.nomAffichage} » à la corbeille ?`, () => void postAction({ action: "file_trash", id: f.id }))}>
                                <Ic name="trash" />
                              </button>
                            )}
                            <FileActionsMenu f={f} rights={rights} onAction={(a) => {
                              if (a === "preview") { setFileCtx(f); setModal("preview"); }
                              else if (a === "versions") { setFileCtx(f); setModal("versions"); }
                              else if (a === "print" && f.preview) printFile(f);
                              else if (a === "edit") { setFileCtx(f); setModal("edit"); }
                              else if (a === "move") { setFileCtx(f); setModal("moveFile"); }
                              else if (a === "copy") { setFileCtx(f); setModal("copyFile"); }
                              else if (a === "version") openUpload("version", f);
                              else if (a === "delete") askDelete(`Envoyer « ${f.nomAffichage} » à la corbeille ?`, () => void postAction({ action: "file_trash", id: f.id }));
                            }} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {data.pages > 1 && (
                <nav className="ged-pagination">
                  {Array.from({ length: data.pages }, (_, i) => i + 1)
                    .filter((p) => p === 1 || p === data.pages || Math.abs(p - data.page) <= 2)
                    .map((p, idx, arr) => (
                      <React.Fragment key={p}>
                        {idx > 0 && arr[idx - 1] !== p - 1 && <span>…</span>}
                        <a href={href({ page: p === 1 ? undefined : String(p) })} className={p === data.page ? "active" : ""}>{p}</a>
                      </React.Fragment>
                    ))}
                </nav>
              )}
            </>
          )}

          {/* ── Corbeille ── */}
          {mode === "trash" && (
            <>
              <div className="ged-card ged-mb-3">
                <h1 className="ged-h1" style={{ marginBottom: ".1rem" }}><Ic name="trash" /> Corbeille</h1>
                <p className="ged-muted" style={{ margin: 0 }}>Restaurez les éléments supprimés{rights.isAdmin ? " ou supprimez-les définitivement." : ". Seul un administrateur peut les supprimer définitivement."}</p>
              </div>
              <div className="ged-card p-0 ged-table-responsive">
                <table className="ged-table ged-stack">
                  <thead><tr><th>Élément</th><th>Supprimé le</th><th>Par</th><th className="text-end">Actions</th></tr></thead>
                  <tbody>
                    {!data.trash.folders.length && !data.trash.files.length && (
                      <tr><td colSpan={4}><div className="ged-empty"><Ic name="trash" />La corbeille est vide.</div></td></tr>
                    )}
                    {[
                      ...data.trash.folders.map((r) => ({ ...r, _t: "folder" as const })),
                      ...data.trash.files.map((r) => ({ ...r, _t: "file" as const })),
                    ].map((r) => {
                      const isF = r._t === "folder";
                      const nom = isF ? (r as GedData["trash"]["folders"][number]).nom : (r as GedData["trash"]["files"][number]).nomAffichage;
                      const dossierNom = isF ? null : (r as GedData["trash"]["files"][number]).dossierNom;
                      const ext = isF ? "" : (r as GedData["trash"]["files"][number]).extension;
                      const [icName, icCol] = isF ? ["folder", "#f5b83d"] : fileIcon(ext);
                      return (
                        <tr key={`${r._t}-${r.id}`}>
                          <td>
                            <Ic name={icName} fill={isF} style={{ color: icCol, marginRight: 8, verticalAlign: -3 }} />
                            <strong>{nom}</strong>
                            {dossierNom && <div className="ged-muted ged-small">dans {dossierNom}</div>}
                          </td>
                          <td className="ged-small">{fmtDate(r.deletedAt)}</td>
                          <td className="ged-small">{r.par}</td>
                          <td className="ged-actions-cell" style={{ whiteSpace: "nowrap" }}>
                            {canW && r.peutRestaurer && (
                              <button className="ged-btn ged-btn-ghost ged-btn-sm" onClick={() => void postAction({ action: isF ? "folder_restore" : "file_restore", id: r.id })}>
                                <Ic name="rotate-ccw" size={13} /> Restaurer
                              </button>
                            )}
                            {rights.isAdmin && (
                              <button className="ged-btn ged-btn-ghost ged-btn-red-ghost ged-btn-sm" title="Suppression définitive"
                                onClick={() => askDelete("Suppression définitive et irréversible. Continuer ?", () => void postAction({ action: isF ? "folder_purge" : "file_purge", id: r.id }))}>
                                <Ic name="x-octagon" size={13} />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </main>
      </div>

      {/* ── Modales ── */}

      {/* Nouveau dossier */}
      {modal === "folder" && canW && (
        <Modal id="mFolder" title="Nouveau dossier" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedFolderForm">Créer</button></>}>
          <form id="gedFolderForm" onSubmit={(e) => submitForm(e, { action: "folder_create", parent_id: data.cur || "0" })}>
            <label>Nom</label>
            <input name="nom" className="ged-input ged-mb-3" required maxLength={180} autoFocus />
            <label>Dossier parent</label>
            <select name="parent_id" className="ged-select" defaultValue={data.cur || "0"}>
              <option value="0">— Racine —</option>
              {data.editOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </form>
        </Modal>
      )}

      {/* Upload */}
      {modal === "upload" && canW && (
        <Modal id="mUpload" title={upload.mode === "version" ? `Nouvelle version — ${fileCtx?.nomAffichage || ""}` : "Uploader des fichiers"} onClose={closeModal} size="lg"
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Fermer</button>
            <button className="ged-btn ged-btn-primary" type="submit" form="gedUploadForm" disabled={upload.sending || !upload.queue.some((q) => !q.err && q.state !== "ok")}>
              <Ic name="cloud-upload" size={14} /> Envoyer
            </button></>}>
          <form id="gedUploadForm" onSubmit={sendUpload}>
            <input type="hidden" name="mode" value={upload.mode} />
            <input type="hidden" name="fichier_id" value={upload.fid || ""} />
            {upload.mode !== "version" && (
              <div className={`ged-drop${dragOver ? " over" : ""}`} ref={dropRef}
                onClick={() => fileInputRef.current?.click()}
                onDragEnter={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={(e) => { e.preventDefault(); setDragOver(false); }}
                onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
                role="button" tabIndex={0}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInputRef.current?.click(); } }}>
                <Ic name="cloud-upload" />
                <div style={{ fontWeight: 600, marginTop: 4 }}>Glissez-déposez vos fichiers ici ou cliquez pour parcourir</div>
                <div className="ged-muted ged-small">PDF, Word, Excel, images · {fmtSize(data.maxSize)} max par fichier</div>
                <input ref={fileInputRef} type="file" multiple
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp"
                  style={{ display: "none" }}
                  onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
                <button type="button" className="ged-btn ged-btn-ghost ged-btn-sm ged-mt-2" style={{ display: "" }}
                  onClick={(e) => { e.stopPropagation(); camInputRef.current?.click(); }}>
                  <Ic name="camera" size={13} /> Prendre une photo
                </button>
                <input ref={camInputRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }}
                  onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
              </div>
            )}
            {upload.mode === "version" && (
              <div className="ged-drop" style={{ cursor: "default" }}>
                <Ic name="layers" />
                <div style={{ fontWeight: 600, marginTop: 4 }}>Choisissez le nouveau fichier</div>
                <div className="ged-muted ged-small">{fmtSize(data.maxSize)} max</div>
                <input type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp" style={{ display: "none" }} id="gedVersionInput"
                  onChange={(e) => { if (e.target.files) addFiles(e.target.files); }} />
                <button type="button" className="ged-btn ged-btn-ghost ged-btn-sm ged-mt-2" onClick={() => document.getElementById("gedVersionInput")?.click()}>
                  <Ic name="folder-open" size={13} /> Parcourir
                </button>
              </div>
            )}
            <ul className="ged-ulist">
              {upload.queue.map((q, i) => (
                <li key={i}>
                  <span>{q.file.name} <span className="ged-muted">({fmtSize(q.file.size)})</span></span>
                  <span className={q.err || q.state === "ko" ? "bad" : q.state === "ok" ? "good" : "ged-muted"}>{q.err || q.msg || (q.state === "ok" ? "Envoyé" : "Prêt")}</span>
                </li>
              ))}
            </ul>
            {upload.progress > 0 && upload.progress < 100 && (
              <div className="ged-progress"><div style={{ width: `${upload.progress}%` }} /></div>
            )}
            {upload.mode !== "version" ? (
              <div className="ged-grid-2" style={{ marginTop: ".7rem" }}>
                <div>
                  <label>Dossier de destination</label>
                  <select name="dossier_id" className="ged-select" required defaultValue={data.cur || ""}>
                    <option value="">— Choisir —</option>
                    {data.editOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
                <div style={upload.queue.filter((q) => !q.err).length === 1 ? undefined : { display: "none" }}>
                  <label>Nom (si un seul fichier)</label>
                  <input name="nom" className="ged-input" maxLength={255} />
                </div>
                <div>
                  <label>Thème</label>
                  <select name="theme_id" className="ged-select">
                    <option value="">— Aucun —</option>
                    {data.themes.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}
                  </select>
                </div>
                <div>
                  <label>… ou nouveau thème</label>
                  <input name="theme_new" className="ged-input" maxLength={120} />
                </div>
                <div style={{ gridColumn: "1 / -1" }}>
                  <label>Description</label>
                  <textarea name="description" className="ged-input" rows={2} maxLength={2000} />
                </div>
                <div style={{ gridColumn: "1 / -1" }}>
                  <label>Labels (séparés par des virgules)</label>
                  <input name="labels" className="ged-input" placeholder="ex : urgent, contrat, 2026" />
                  {data.labels.length > 0 && (
                    <div className="ged-mt-2">
                      {data.labels.map((l) => (
                        <span key={l.id} className="ged-chip ged-chip-pick" style={{ background: l.couleur }}
                          onClick={(e) => {
                            e.preventDefault();
                            const inp = (e.target as HTMLElement).closest("form")?.querySelector<HTMLInputElement>("[name=labels]");
                            if (inp) inp.value = inp.value.trim() ? inp.value.replace(/[,\s]+$/, "") + ", " + l.nom : l.nom;
                          }}>
                          + {l.nom}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div style={{ marginTop: ".7rem" }}>
                <label>Note de version</label>
                <input name="note" className="ged-input" maxLength={255} />
              </div>
            )}
          </form>
        </Modal>
      )}

      {/* Modifier fichier */}
      {modal === "edit" && fileCtx && (
        <Modal id="mEdit" title="Modifier le fichier" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedEditForm">Enregistrer</button></>}>
          <form id="gedEditForm" onSubmit={(e) => submitForm(e, { action: "file_update", id: fileCtx.id })}>
            <label>Nom</label>
            <input name="nom" className="ged-input ged-mb-2" required maxLength={255} defaultValue={fileCtx.nomAffichage} />
            <label>Description</label>
            <textarea name="description" className="ged-input ged-mb-2" rows={2} defaultValue={fileCtx.description || ""} />
            <div className="ged-grid-2">
              <div>
                <label>Thème</label>
                <select name="theme_id" className="ged-select" defaultValue={fileCtx.themeId || ""}>
                  <option value="">— Aucun —</option>
                  {data.themes.map((t) => <option key={t.id} value={t.id}>{t.nom}</option>)}
                </select>
              </div>
              <div>
                <label>… ou nouveau thème</label>
                <input name="theme_new" className="ged-input" maxLength={120} />
              </div>
            </div>
            <label className="ged-mt-2">Labels (virgules)</label>
            <input name="labels" className="ged-input" defaultValue={fileCtx.labels.map((l) => l.nom).join(", ")} />
          </form>
        </Modal>
      )}

      {/* Déplacer fichier */}
      {modal === "moveFile" && fileCtx && (
        <Modal id="mMoveFile" title="Déplacer le fichier" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedMoveFileForm">Déplacer</button></>}>
          <form id="gedMoveFileForm" onSubmit={(e) => submitForm(e, { action: "file_move", id: fileCtx.id })}>
            <label>Dossier de destination</label>
            <select name="dossier_id" className="ged-select" defaultValue={fileCtx.dossierId}>
              {data.editOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </form>
        </Modal>
      )}

      {/* Copier fichier */}
      {modal === "copyFile" && fileCtx && (
        <Modal id="mCopyFile" title="Copier le fichier vers…" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedCopyFileForm">Copier</button></>}>
          <form id="gedCopyFileForm" onSubmit={(e) => submitForm(e, { action: "file_copy", id: fileCtx.id })}>
            <label>Dossier de destination</label>
            <select name="dossier_id" className="ged-select" defaultValue="">
              <option value="" disabled>— Choisir —</option>
              {data.editOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <p className="ged-muted ged-small ged-mt-2" style={{ marginBottom: 0 }}>Le fichier sera dupliqué avec ses versions et ses labels. L'original est conservé.</p>
          </form>
        </Modal>
      )}

      {/* Renommer dossier */}
      {modal === "rename" && curFolder && (
        <Modal id="mRename" title="Renommer le dossier" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedRenameForm">Renommer</button></>}>
          <form id="gedRenameForm" onSubmit={(e) => submitForm(e, { action: "folder_rename", id: curFolder.id })}>
            <input name="nom" className="ged-input" required maxLength={180} defaultValue={curFolder.nom} />
          </form>
        </Modal>
      )}

      {/* Déplacer dossier */}
      {modal === "moveFolder" && curFolder && (
        <Modal id="mMoveFolder" title="Déplacer le dossier" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedMoveFolderForm">Déplacer</button></>}>
          <form id="gedMoveFolderForm" onSubmit={(e) => submitForm(e, { action: "folder_move", id: curFolder.id })}>
            <label>Nouveau dossier parent</label>
            <select name="parent_id" className="ged-select" defaultValue={curFolder.parentId || "0"}>
              <option value="0">— Racine —</option>
              {folderMoveOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </form>
        </Modal>
      )}

      {/* Copier dossier */}
      {modal === "copyFolder" && curFolder && (
        <Modal id="mCopyFolder" title="Copier le dossier vers…" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedCopyFolderForm">Copier</button></>}>
          <form id="gedCopyFolderForm" onSubmit={(e) => submitForm(e, { action: "folder_copy", id: curFolder.id })}>
            <label>Dossier parent de destination</label>
            <select name="parent_id" className="ged-select" defaultValue="0">
              <option value="0">— Racine —</option>
              {folderMoveOpts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <p className="ged-muted ged-small ged-mt-2" style={{ marginBottom: 0 }}>Le dossier sera dupliqué avec tous ses sous-dossiers, fichiers, versions et labels. L'original est conservé. Les restrictions d'accès et partages ne sont pas copiés.</p>
          </form>
        </Modal>
      )}

      {/* Statut / verrouillage */}
      {modal === "status" && curFolder && (
        <Modal id="mStatus" title="Statut du dossier" onClose={closeModal}
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button>
            <button className="ged-btn ged-btn-primary" type="submit" form="gedStatusForm" disabled={curFolder.statut === "complet" && curFolder.verrouille && !rights.isAdmin}>Enregistrer</button></>}>
          <form id="gedStatusForm" onSubmit={(e) => submitForm(e, { action: "folder_status", id: curFolder.id })}>
            {curFolder.statut === "complet" && curFolder.verrouille && !rights.isAdmin && (
              <div className="alert-warn">Ce dossier est verrouillé : seul un administrateur peut le rouvrir.</div>
            )}
            <div className="ged-flex-between">
              <label>Statut</label>
              {!(curFolder.statut === "complet" && curFolder.verrouille && !rights.isAdmin) && (
                <button type="button" className="ged-btn ged-btn-ghost ged-btn-sm" onClick={() => {
                  const el = document.getElementById("stNew");
                  el?.classList.toggle("d-none");
                }}><Ic name="plus" size={12} /> Ajouter</button>
              )}
            </div>
            <select name="statut" id="stSel" className="ged-select ged-mb-2"
              disabled={curFolder.statut === "complet" && curFolder.verrouille && !rights.isAdmin}
              defaultValue={curFolder.statutId ? `s:${curFolder.statutId}` : curFolder.statut}>
              <option value="en_cours">En cours</option>
              <option value="complet">Complet</option>
              {data.statuts.map((st) => (
                <option key={st.id} value={`s:${st.id}`}>{st.nom}{st.base === "complet" ? " (type Complet)" : ""}</option>
              ))}
            </select>
            <div id="stNew" className="d-none">
              <div className="ged-card" style={{ background: "var(--g-surface2)", padding: ".6rem" }}>
                <div className="ged-grid-2">
                  <div style={{ gridColumn: "1 / -1" }}>
                    <label>Nom du nouveau statut</label>
                    <input name="st_nom" className="ged-input ged-input-sm" maxLength={60} placeholder="ex : En validation" />
                  </div>
                  <div>
                    <label>Couleur</label>
                    <input type="color" name="st_couleur" defaultValue="#3b82f6" className="ged-input" style={{ padding: 2, height: 34 }} />
                  </div>
                  <div>
                    <label>Comportement</label>
                    <select name="st_base" className="ged-select ged-select-sm">
                      <option value="en_cours">Comme « En cours »</option>
                      <option value="complet">Comme « Complet » (verrouillable)</option>
                    </select>
                  </div>
                  <div style={{ gridColumn: "1 / -1" }}>
                    <button type="submit" name="action" value="statut_create" className="ged-btn ged-btn-primary ged-btn-sm"
                      onClick={(e) => {
                        // Soumission séparée : statut_create porte l'id du dossier
                        e.preventDefault();
                        const fd = new FormData(e.currentTarget.closest("form") as HTMLFormElement);
                        void postAction({
                          action: "statut_create", id: curFolder.id,
                          st_nom: String(fd.get("st_nom") || ""),
                          st_couleur: String(fd.get("st_couleur") || ""),
                          st_base: String(fd.get("st_base") || ""),
                        }).then((ok) => { if (ok) closeModal(); });
                      }}>
                      <Ic name="plus" size={12} /> Créer le statut
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div className="ged-check ged-mt-2">
              <input type="checkbox" name="verrouille" value="1" id="stLock" defaultChecked={curFolder.verrouille}
                disabled={curFolder.statut === "complet" && curFolder.verrouille && !rights.isAdmin} />
              <label htmlFor="stLock" style={{ margin: 0, textTransform: "none", fontWeight: 400 }}>Verrouiller (seul un administrateur pourra rouvrir et modifier le contenu)</label>
            </div>
          </form>
        </Modal>
      )}

      {/* Partage */}
      {modal === "share" && curFolder && data.canWHere && (
        <Modal id="mShare" title={<><Ic name="users" /> Partager « {curFolder.nom} »</>} onClose={closeModal} size="lg">
          <p className="ged-muted ged-small">Les utilisateurs choisis pourront consulter ce dossier, ses sous-dossiers et ses fichiers, en lecture seule (aperçu et téléchargement).</p>
          <form onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            void postAction({ action: "share_add", id: curFolder.id, users: fd.getAll("users[]").map(String) }).then((ok) => { if (ok) closeModal(); });
          }} className="ged-mb-3">
            <label>Partager avec</label>
            {data.shareCandidates.length ? (
              <>
                <select name="users[]" multiple size={5} className="ged-select ged-mb-2">
                  {data.shareCandidates.map((u) => <option key={u.id} value={u.id}>{u.nom}</option>)}
                </select>
                <div className="ged-muted ged-small ged-mb-2">Ctrl/Cmd + clic pour en sélectionner plusieurs.</div>
                <button className="ged-btn ged-btn-primary ged-btn-sm"><Ic name="share" size={13} /> Partager en lecture seule</button>
              </>
            ) : (
              <div className="ged-muted ged-small">Aucun autre utilisateur disponible.</div>
            )}
          </form>
          <h6 className="ged-h2">Déjà partagé avec</h6>
          {!data.shareRows.length && <div className="ged-muted ged-small">Aucun partage.</div>}
          {data.shareRows.map((sr) => (
            <div key={sr.userId} className="ged-flex-between" style={{ padding: ".5rem 0", borderBottom: "1px solid var(--g-line)" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sr.nom}</div>
                <div className="ged-muted ged-small">Lecture seule · par {sr.par}</div>
              </div>
              {(data.canManageAcc || sr.sharedBy === data.rights.userId) && (
                <button className="ged-btn ged-btn-ghost ged-btn-red-ghost ged-btn-sm" title="Retirer le partage"
                  onClick={() => askDelete(`Retirer l'accès partagé de ${sr.nom} ?`, () => void postAction({ action: "share_remove", id: curFolder.id, user_id: sr.userId }))}>
                  <Ic name="x" size={13} />
                </button>
              )}
            </div>
          ))}
        </Modal>
      )}

      {/* Gestion des accès */}
      {modal === "access" && curFolder && data.canManageAcc && (
        <Modal id="mAccess" title={<><Ic name="shield-lock" /> Accès au dossier « {curFolder.nom} »</>} onClose={closeModal} size="lg"
          footer={<><button className="ged-btn ged-btn-ghost" onClick={closeModal}>Annuler</button><button className="ged-btn ged-btn-primary" type="submit" form="gedAccessForm">Enregistrer</button></>}>
          <form id="gedAccessForm" onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const acces: Record<string, string> = {};
            for (const u of data.accUsers) acces[u.id] = String(fd.get(`acces[${u.id}]`) || "modification");
            void postAction({ action: "folder_access", id: curFolder.id, acces }).then((ok) => { if (ok) closeModal(); });
          }}>
            <p className="ged-muted ged-small">Par défaut, chaque utilisateur a un accès en modification. Restreignez l'accès à ce dossier et à ses sous-dossiers : vous (créateur) et les administrateurs gardent toujours un accès complet.</p>
            {!data.accUsers.length && <div className="ged-muted ged-small">Aucun autre utilisateur.</div>}
            {data.accUsers.map((au) => {
              const lv = data.accRows[au.id] || "modification";
              return (
                <div key={au.id} className="ged-flex-between" style={{ padding: ".5rem 0", borderBottom: "1px solid var(--g-line)" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{au.nom}</div>
                    <div className="ged-muted ged-small">{au.roleNom}</div>
                  </div>
                  <select name={`acces[${au.id}]`} className="ged-select ged-select-sm" style={{ width: "auto", minWidth: 170 }} defaultValue={lv}>
                    <option value="modification">Modification</option>
                    <option value="lecture">Lecture seule</option>
                    <option value="aucun">Pas d'accès</option>
                  </select>
                </div>
              );
            })}
          </form>
        </Modal>
      )}

      {/* Aperçu — inline pour PDF/images, fiche détaillée pour les autres types */}
      {modal === "preview" && fileCtx && (
        <Modal id="mPreview" title={fileCtx.nomAffichage} onClose={closeModal} size="xl"
          footer={<>
            <a className="ged-btn ged-btn-ghost" href={`/api/ged/file/${fileCtx.id}/content?mode=download`}><Ic name="download" size={14} /> Télécharger</a>
            {fileCtx.preview && <button className="ged-btn ged-btn-ghost" onClick={() => printFile(fileCtx)}><Ic name="printer" size={14} /> Imprimer</button>}
          </>}>
          {fileCtx.preview ? (
            fileCtx.extension.toLowerCase() === "pdf" ? (
              <iframe className="ged-preview" src={`/api/ged/file/${fileCtx.id}/content?mode=view`} title={fileCtx.nomAffichage} />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="ged-preview-img" src={`/api/ged/file/${fileCtx.id}/content?mode=view`} alt={fileCtx.nomAffichage} />
            )
          ) : (
            <PreviewFallback f={fileCtx} />
          )}
        </Modal>
      )}

      {/* Historique versions */}
      {modal === "versions" && fileCtx && (
        <Modal id="mVersions" title={`Historique — ${fileCtx.nomAffichage}`} onClose={closeModal} size="lg">
          <div className="ged-table-responsive" style={{ margin: "-.5rem" }}>
            <table className="ged-table">
              <thead><tr><th>Version</th><th>Fichier</th><th>Taille</th><th>Date</th><th>Par</th><th></th></tr></thead>
              <tbody>
                {fileCtx.versions.length === 0 && <tr><td colSpan={6} className="ged-muted" style={{ textAlign: "center", padding: "1rem" }}>Aucune version.</td></tr>}
                {fileCtx.versions.map((v, i) => (
                  <tr key={v.id}>
                    <td><span className="ged-pill">v{v.versionNumero}</span>{i === 0 && <> <span className="ged-pill is-ok">actuelle</span></>}</td>
                    <td>{v.nomOriginal}{v.note && <div className="ged-muted ged-small">{v.note}</div>}</td>
                    <td>{fmtSize(v.taille)}</td>
                    <td className="ged-small">{fmtDate(v.createdAt)}</td>
                    <td className="ged-small">{v.auteur}</td>
                    <td className="text-end">
                      <a className="ged-btn ged-btn-ghost ged-btn-sm" href={`/api/ged/file/${fileCtx.id}/content?mode=download&v=${v.versionNumero}`}><Ic name="download" size={13} /></a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}

      {/* Confirmation suppression par code */}
      {delConfirm && (
        <Modal id="mDelConfirm" title={<><Ic name="triangle-alert" className="ged-bad" style={{ color: "var(--g-bad)" }} /> Confirmer la suppression</>} onClose={() => setDelConfirm(null)}>
          <p>{delConfirm.msg}</p>
          <div style={{ textAlign: "center", marginBottom: 8 }}>
            <span className="ged-small ged-muted" style={{ display: "block", marginBottom: 4 }}>Saisissez ce code pour confirmer :</span>
            <span className="ged-pill is-bad" style={{ fontSize: "1.1rem", letterSpacing: ".25em", fontFamily: "monospace", userSelect: "all" }}>{delExpected}</span>
          </div>
          <input
            type="text" className="ged-input" autoComplete="off" placeholder="Code de confirmation"
            style={{ textAlign: "center", fontFamily: "monospace", letterSpacing: ".25em" }}
            value={delCode}
            onChange={(e) => { setDelCode(e.target.value); setDelErr(false); }}
            onKeyDown={(e) => { if (e.key === "Enter" && delOk) confirmDelete(); }}
            autoFocus
          />
          {delErr && <div className="ged-small" style={{ color: "var(--g-bad)", textAlign: "center", marginTop: 4 }}>Code incorrect, vérifiez votre saisie.</div>}
          <div className="ged-flex ged-mt-3" style={{ justifyContent: "flex-end" }}>
            <button className="ged-btn ged-btn-ghost" onClick={() => setDelConfirm(null)}>Annuler</button>
            <button className="ged-btn ged-btn-red" onClick={confirmDelete} disabled={!delOk}><Ic name="trash" size={14} /> Supprimer</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// Fiche d'aperçu pour les types non rendables dans le navigateur (Word, Excel…).
function PreviewFallback({ f }: { f: GedFile }) {
  const [ic, col, bg] = fileIcon(f.extension);
  return (
    <div style={{ textAlign: "center", padding: "2rem 1rem" }}>
      <div className="ged-ico" style={{ background: bg, width: 72, height: 72, borderRadius: 16, margin: "0 auto .8rem" }}>
        <Ic name={ic} style={{ color: col, width: 38, height: 38 }} />
      </div>
      <div style={{ fontWeight: 700, fontSize: "1.05rem" }}>{f.nomAffichage}</div>
      <div className="ged-muted ged-small ged-mt-1">
        {f.extension.toUpperCase()} · {fmtSize(f.taille)} · v{f.versionCourante} · {fmtDateOnly(f.createdAt)} · {f.auteur}
      </div>
      {f.dossierNom && <div className="ged-muted ged-small">Dossier : {f.dossierNom}</div>}
      {(f.themeNom || f.labels.length > 0) && (
        <div className="ged-mt-2">
          {f.themeNom && <span className="ged-chip" style={{ background: f.themeCouleur || "#64748b" }}>{f.themeNom}</span>}
          {f.labels.map((l) => <span key={l.id} className="ged-chip" style={{ background: l.couleur, opacity: .85 }}>#{l.nom}</span>)}
        </div>
      )}
      {f.description && <p className="ged-small" style={{ marginTop: ".8rem", color: "var(--g-text)" }}>{f.description}</p>}
      <p className="ged-muted ged-small ged-mt-3" style={{ marginBottom: 0 }}>
        Aperçu intégral non disponible pour ce type de fichier — utilisez « Télécharger » pour l'ouvrir avec le logiciel adapté.
      </p>
    </div>
  );
}

// ─── Menus « ⋯ » des fichiers et dossiers ───

// Position fixe calculée depuis le bouton déclencheur : le menu échappe aux
// conteneurs à overflow (tableau scrollable, cartes) et ne peut plus être rogné.
function useAnchoredMenu() {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const ref = useRef<HTMLSpanElement>(null);

  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const up = r.bottom + 320 > window.innerHeight && r.top > 320;
      setPos(up ? { top: r.top - 4, left: r.right, up: true } : { top: r.bottom + 4, left: r.right, up: false });
    }
    setOpen(true);
  };
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onScroll = () => close();
    document.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  return { open, pos, toggle, close, btnRef, ref, setOpen };
}

const MENU_STYLE = (pos: { top: number; left: number; up: boolean } | null): React.CSSProperties => ({
  position: "fixed",
  top: pos ? pos.top : 0,
  left: pos ? pos.left : 0,
  transform: pos ? (pos.up ? "translate(-100%, -100%)" : "translateX(-100%)") : "none",
  zIndex: 1200,
});

function FileActionsMenu({ f, rights, onAction }: {
  f: GedFile; rights: GedData["rights"]; onAction: (a: string) => void;
}) {
  const { open, pos, toggle, btnRef, ref, setOpen } = useAnchoredMenu();
  const editable = f.canWF && !f.locked;
  return (
    <span className="ged-menu" ref={ref}>
      <button ref={btnRef} className="ged-btn ged-btn-ghost ged-btn-sm" onClick={toggle} aria-label="Actions"><Ic name="more-vertical" /></button>
      {open && (
        <ul className="ged-menu-list" style={MENU_STYLE(pos)}>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("preview"); }}><Ic name="eye" /> Aperçu</button></li>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("versions"); }}><Ic name="history" /> Historique ({f.versions.length})</button></li>
          {f.preview && <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("print"); }}><Ic name="printer" /> Imprimer</button></li>}
          {editable ? (
            <>
              <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("edit"); }}><Ic name="pencil" /> Modifier</button></li>
              <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("move"); }}><Ic name="move" /> Déplacer</button></li>
              <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("copy"); }}><Ic name="copy" /> Copier vers…</button></li>
              <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("version"); }}><Ic name="layers" /> Nouvelle version</button></li>
              {rights.canD && (<><li className="ged-menu-divider" /><li><button className="ged-menu-item danger" onClick={() => { setOpen(false); onAction("delete"); }}><Ic name="trash" /> Supprimer</button></li></>)}
            </>
          ) : f.locked ? (
            <li><span className="ged-menu-item disabled"><Ic name="lock" /> Dossier verrouillé</span></li>
          ) : null}
        </ul>
      )}
    </span>
  );
}

function FolderActionsMenu({ data, onAction }: { data: GedData; onAction: (a: string) => void }) {
  const { open, pos, toggle, btnRef, ref, setOpen } = useAnchoredMenu();
  return (
    <span className="ged-menu" ref={ref}>
      <button ref={btnRef} className="ged-btn ged-btn-blue ged-btn-sm" onClick={toggle}><Ic name="more-horizontal" /> Actions du dossier</button>
      {open && (
        <ul className="ged-menu-list" style={MENU_STYLE(pos)}>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("rename"); }}><Ic name="pencil" /> Renommer</button></li>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("move"); }}><Ic name="move" /> Déplacer</button></li>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("copy"); }}><Ic name="copy" /> Copier vers…</button></li>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("status"); }}><Ic name="flag" /> Statut / verrouillage</button></li>
          <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("share"); }}><Ic name="users" /> Partager (lecture seule)</button></li>
          {data.canManageAcc && <li><button className="ged-menu-item" onClick={() => { setOpen(false); onAction("access"); }}><Ic name="shield-lock" /> Gérer les accès</button></li>}
          {data.rights.canD && (<><li className="ged-menu-divider" /><li><button className="ged-menu-item danger" onClick={() => { setOpen(false); onAction("delete"); }}><Ic name="trash" /> Supprimer</button></li></>)}
        </ul>
      )}
    </span>
  );
}
