// ============================================================
// legal-ingest.ts — utilitaires partagés des connecteurs du
// corpus juridique (scripts/ingest-*.ts).
//
// Fournit :
//   - chargement .env
//   - fetch poli avec jar à cookies + résolution du challenge
//     anti-robot Anubis (proof-of-work SHA-256) utilisé par
//     juricaf.org
//   - htmlToText / pdfToText
//   - upsertLegalDocument : insertion ou mise à jour d'un
//     LegalDocument dans le schéma public (upsert par
//     source+externalId)
//   - ImportWriter : accumule les documents pour un export
//     JSON au format de /api/superadmin/legal/documents/import
//     (--dry-run) ou écrit directement en base.
// ============================================================
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import path from "path";
import crypto from "crypto";
import { publicPrisma } from "../../lib/prisma";

/* ------------------------------------------------------------------ */
/* .env + arguments                                                    */
/* ------------------------------------------------------------------ */

const envPath = path.join(process.cwd(), ".env");
export function loadEnv() {
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    if (k && process.env[k] === undefined) process.env[k] = t.slice(i + 1).trim();
  }
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
export const has = (name: string) => process.argv.includes(`--${name}`);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* HTTP poli : cookies + Anubis                                        */
/* ------------------------------------------------------------------ */

const UA =
  "CabinetLegalBot/1.0 (+https://cabinet.sn ; recherche juridique) ";

export interface Jar {
  cookies: Map<string, string>;
}

function cookieHeader(jar: Jar, url: string): string {
  // Envoi de tous les cookies connus (mono-domaine par script en
  // pratique : juricaf.org, conseilconstitutionnel.sn…).
  return [...jar.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function storeCookies(jar: Jar, res: Response) {
  const setCookies = res.headers.getSetCookie?.() || [];
  for (const sc of setCookies) {
    const [pair] = sc.split(";");
    const i = pair.indexOf("=");
    if (i > 0) jar.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}

interface AnubisChallenge {
  rules?: { algorithm?: string; difficulty?: number };
  challenge?: {
    id: string;
    randomData: string;
    difficulty: number;
    method?: string;
    issuedAt?: string;
  };
}

function parseJsonScript(html: string, id: string): any {
  const m = html.match(
    new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)</script>`)
  );
  if (!m) return null;
  try {
    return JSON.parse(m[1].trim());
  } catch {
    return null;
  }
}

/// Résout le proof-of-work Anubis « fast » (SHA-256) :
/// hash(randomData + nonce) doit commencer par `difficulty`
/// zéros hexadécimaux (interprétation : octets puis demi-octet,
/// cf. worker sha256-webcrypto.mjs d'Anubis 1.25).
function solveAnubisPow(randomData: string, difficulty: number): {
  nonce: number;
  hash: string;
} {
  const fullBytes = Math.floor(difficulty / 2);
  const oddNibble = difficulty % 2 !== 0;
  for (let nonce = 0; ; nonce++) {
    const hash = crypto
      .createHash("sha256")
      .update(randomData + String(nonce))
      .digest("hex");
    const bytes = Buffer.from(hash, "hex");
    let ok = true;
    for (let i = 0; i < fullBytes; i++) {
      if (bytes[i] !== 0) {
        ok = false;
        break;
      }
    }
    if (ok && oddNibble && (bytes[fullBytes] >> 4) !== 0) ok = false;
    if (ok) return { nonce, hash };
  }
}

async function passAnubis(
  jar: Jar,
  pageUrl: string,
  html: string
): Promise<boolean> {
  const parsed = parseJsonScript(html, "anubis_challenge") as AnubisChallenge | null;
  const ch = parsed?.challenge;
  if (!ch?.randomData || !ch.id) return false;
  const difficulty = ch.difficulty ?? parsed?.rules?.difficulty ?? 4;
  const t0 = Date.now();
  const { nonce, hash } = solveAnubisPow(ch.randomData, difficulty);
  const elapsed = Date.now() - t0;
  const passUrl = new URL(
    "/.within.website/x/cmd/anubis/api/pass-challenge",
    pageUrl
  );
  passUrl.searchParams.set("id", ch.id);
  passUrl.searchParams.set("response", hash);
  passUrl.searchParams.set("nonce", String(nonce));
  passUrl.searchParams.set("redir", pageUrl);
  passUrl.searchParams.set("elapsedTime", String(elapsed));
  const res = await fetch(passUrl.toString(), {
    headers: { "User-Agent": UA, Cookie: cookieHeader(jar, pageUrl) },
    redirect: "manual",
  });
  storeCookies(jar, res);
  return true;
}

export interface FetchOptions {
  delay?: number; // ms de politesse AVANT la requête
  retries?: number;
  accept?: string;
  binary?: boolean; // retourne ArrayBuffer
}

/// GET avec gestion d'Anubis (un seul essai de challenge par
/// requête) et cookies persistants dans le jar.
export async function fetchPolite(
  url: string,
  jar: Jar,
  opts: FetchOptions = {}
): Promise<{ body: string | ArrayBuffer; res: Response }> {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (opts.delay) await sleep(opts.delay);
    const headers: Record<string, string> = { "User-Agent": UA };
    const ck = cookieHeader(jar, url);
    if (ck) headers.Cookie = ck;
    if (opts.accept) headers.Accept = opts.accept;
    const res = await fetch(url, { headers, redirect: "follow" });
    storeCookies(jar, res);
    if (res.status === 304) return { body: "", res };
    const ct = res.headers.get("content-type") || "";
    if (opts.binary || ct.includes("pdf") || ct.includes("octet-stream")) {
      const buf = await res.arrayBuffer();
      return { body: buf, res };
    }
    const text = await res.text();
    // Challenge Anubis → on résout le PoW et on réessaie une fois.
    if (
      text.includes('id="anubis_challenge"') &&
      text.includes("anubis_version")
    ) {
      if (attempt === 0) {
        const ok = await passAnubis(jar, url, text);
        if (ok) continue;
      }
      throw new Error(`Anubis non résolu pour ${url}`);
    }
    if (res.status >= 500 && attempt < retries) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} pour ${url}`);
    return { body: text, res };
  }
  throw new Error(`Échecs répétés pour ${url}`);
}

/* ------------------------------------------------------------------ */
/* Extraction texte                                                    */
/* ------------------------------------------------------------------ */

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

/// HTML → texte brut : les balises de structure deviennent des
/// sauts de ligne, le reste est supprimé.
export function htmlToText(html: string): string {
  let t = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|table|blockquote|td|th)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  t = decodeEntities(t);
  t = t
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== ""))
    .join("\n");
  return t.trim();
}

/// Extrait le contenu d'un élément HTML identifié par un regex
/// de début et une balise de fin (ex. <article id="textArret">).
export function extractBlock(html: string, startRe: RegExp, endTag = "</article>"): string {
  const m = html.match(startRe);
  if (!m || m.index === undefined) return "";
  const rest = html.slice(m.index);
  const end = rest.indexOf(endTag);
  if (end === -1) return htmlToText(rest);
  return htmlToText(rest.slice(0, end + endTag.length));
}

/* ------------------------------------------------------------------ */
/* PDF → texte                                                         */
/* ------------------------------------------------------------------ */

let pdfParseMod: any = null;
async function getPdfParse() {
  if (!pdfParseMod) {
    pdfParseMod = await import("pdf-parse");
  }
  return pdfParseMod;
}

/// Extrait le texte d'un PDF (Buffer/ArrayBuffer). Retourne "" si
/// le PDF est scanné ou illisible.
export async function pdfToText(data: ArrayBuffer | Buffer): Promise<string> {
  try {
    const { PDFParse } = await getPdfParse();
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const parser = new PDFParse({ data: new Uint8Array(buf) });
    const result = await parser.getText();
    await parser.destroy().catch(() => {});
    const text = (result as any).text || "";
    return text.length > 50 ? text.trim() : "";
  } catch (e) {
    console.warn(`    pdfToText : ${(e as Error).message}`);
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Import / upsert                                                     */
/* ------------------------------------------------------------------ */

export interface LegalDocInput {
  type: string;
  numero?: string | null;
  titre: string;
  resume?: string | null;
  texte?: string | null;
  juridiction?: string | null;
  matiere?: string | null;
  source: string;
  externalId?: string | null;
  sourceUrl?: string | null;
  statut?: string;
  langue?: string;
  dateAdoption?: string | null; // YYYY-MM-DD
  datePublication?: string | null;
  tags?: string[];
  metadata?: Record<string, unknown> | null;
  relations?: { relatedExternalId: string; type: string; note?: string | null }[];
}

function toDateOnly(v?: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/// Écrit un document dans le corpus (upsert par source+externalId,
/// sinon source+numero+titre). Retourne l'id.
export async function upsertLegalDocument(doc: LegalDocInput): Promise<string> {
  const data: Record<string, unknown> = {
    type: doc.type,
    numero: doc.numero || null,
    titre: doc.titre,
    resume: doc.resume || null,
    texte: doc.texte || null,
    juridiction: doc.juridiction || null,
    matiere: doc.matiere || null,
    source: doc.source,
    externalId: doc.externalId || null,
    sourceUrl: doc.sourceUrl || null,
    statut: doc.statut || "inconnu",
    langue: doc.langue || "fr",
    dateAdoption: toDateOnly(doc.dateAdoption),
    datePublication: toDateOnly(doc.datePublication),
    tags: doc.tags || [],
    metadata: doc.metadata || undefined,
  };

  let existing = null;
  if (doc.externalId) {
    existing = await publicPrisma.legalDocument.findUnique({
      where: { source_externalId: { source: doc.source, externalId: doc.externalId } },
      select: { id: true },
    });
  }
  if (!existing && doc.numero && doc.titre) {
    existing = await publicPrisma.legalDocument.findFirst({
      where: { source: doc.source, numero: doc.numero, titre: doc.titre },
      select: { id: true },
    });
  }
  const record = existing
    ? await publicPrisma.legalDocument.update({ where: { id: existing.id }, data })
    : await publicPrisma.legalDocument.create({ data: data as any });

  // Relations : on ne résout que les cibles déjà présentes dans le
  // corpus (par externalId dans la même source ou toutes sources).
  for (const rel of doc.relations || []) {
    const target = await publicPrisma.legalDocument.findFirst({
      where: { externalId: rel.relatedExternalId },
      select: { id: true },
    });
    if (target && target.id !== record.id) {
      await publicPrisma.legalDocumentRelation.upsert({
        where: {
          documentId_relatedId_type: {
            documentId: record.id,
            relatedId: target.id,
            type: rel.type,
          },
        },
        update: { note: rel.note || null },
        create: {
          documentId: record.id,
          relatedId: target.id,
          type: rel.type,
          note: rel.note || null,
        },
      });
    }
  }
  return record.id;
}

/* ------------------------------------------------------------------ */
/* Sortie : dry-run JSON ou base directe                               */
/* ------------------------------------------------------------------ */

export class IngestWriter {
  docs: LegalDocInput[] = [];
  stats = { created: 0, updated: 0, skipped: 0, errors: 0 };
  constructor(private dryRun: boolean, private outFile?: string) {}

  async write(doc: LegalDocInput) {
    if (this.dryRun) {
      this.docs.push(doc);
      return;
    }
    await upsertLegalDocument(doc);
    this.stats.created++; // le détail created/updated est approximatif
  }

  async finalize(label: string) {
    if (this.dryRun) {
      const out = this.outFile || path.join("data", `legal-import-${label}-${new Date().toISOString().slice(0, 10)}.json`);
      mkdirSync(path.dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify({ documents: this.docs }, null, 2), "utf8");
      console.log(`\nDry-run : ${this.docs.length} document(s) → ${out}`);
    } else {
      console.log(
        `\nTerminé (${label}) : ${this.stats.created} traité(s), ${this.stats.skipped} ignoré(s), ${this.stats.errors} erreur(s).`
      );
    }
  }
}
