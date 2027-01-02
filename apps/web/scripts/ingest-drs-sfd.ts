// ============================================================
// ingest-drs-sfd.ts — textes juridiques de la DRS-SFD (Direction de
// la Réglementation et de la Supervision des Systèmes Financiers
// Décentralisés, Ministère des Finances) : lois, décrets, arrêtés,
// instructions/circulaires BCEAO, décisions, règlements UEMOA,
// traités, actes uniformes, arrêtés d'agrément de SFD.
//
// Source : médiathèque WordPress (API REST ouverte)
//   GET https://drs-sfd.gouv.sn/sitedrs/wp-json/wp/v2/media
//        ?mime_type=application/pdf&per_page=100&page=N
// Les rapports, notes de situation, fascicules, annuaires, guides
// et brochures ne sont PAS des textes juridiques : exclus.
//
// Aucun doublon :
//   1. même contenu binaire / mêmes premiers mots entre deux PDF DRS
//      (copies multiples du même arrêté) → un seul conservé ;
//   2. similarité de texte (shingles de 5 mots) contre TOUT le corpus :
//      texte déjà présent → ignoré ; notice existante quasi vide →
//      enrichie avec le texte complet ;
//   3. même numéro + même type déjà présent → ignoré.
//   Les scans (sans couche texte) sont créés avec texte=null +
//   metadata.ocrNeeded : lancer ensuite
//     node node_modules/tsx/dist/cli.mjs scripts/ocr-legal.ts --source drs-sfd
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-drs-sfd.ts [--dry-run] [--limit N]
// ============================================================
import { createHash } from "node:crypto";
import {
  loadEnv, arg, has, sleep, fetchPolite, pdfToText, decodeEntities,
  upsertLegalDocument,
} from "./lib/legal-ingest";
import type { Jar, LegalDocInput } from "./lib/legal-ingest";
import { publicPrisma } from "../lib/prisma";

loadEnv();

const API = "https://drs-sfd.gouv.sn/sitedrs/wp-json/wp/v2/media";
const DRY_RUN = has("dry-run");
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const DELAY = parseInt(arg("delay") || "300", 10);
const jar: Jar = { cookies: new Map() };

interface WpMedia { id: number; date: string; slug: string; title: { rendered: string }; source_url: string }

/* ------------------------------------------------------------------ */
/* Sélection : textes juridiques uniquement                             */
/* ------------------------------------------------------------------ */

const INCLUDE = /\b(loi|lois|d[ée]cret|d[ée]cision|arr[êe]t[ée]|agr[ée]ment|instruction|circulaire|r[èe]glement|reg_num|trait[ée]|acte[_ ]uniforme|avis[_ ]bceao|fondation|retrait|modification d[ée]nomination|changement d[ée]nomination|mise en place)/i;
const EXCLUDE = /(rapport|note[_ ]|situation|fascicule|donn[ée]es|donnees|annuaire|brochure|guide|analyse|plan[_ ]d|enqu[êe]te|esrif|tableau|comprendre|presentation|pr[ée]sentation|[ée]volution|article[_ ]qualit|snif|textes[_ ]de[_ ]base|recueil|\bCOCC\b|AUSCGIE|^\d+\.[ _-]*JO|blanchiment capitaux n|Loi_2012-31|loi_201506|communiqu|alliance|covid|NS-IMF|NOTE IMF)/i;

/* ------------------------------------------------------------------ */
/* Métadonnées                                                          */
/* ------------------------------------------------------------------ */

const MONTHS: Record<string, string> = {
  janvier: "01", "février": "02", fevrier: "02", mars: "03", avril: "04", mai: "05", juin: "06",
  juillet: "07", "août": "08", aout: "08", septembre: "09", octobre: "10", novembre: "11", "décembre": "12", decembre: "12",
};
const strip = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

function humanize(raw: string): string {
  let t = decodeEntities(raw)
    .replace(/&[a-z]+;|&#\d+;/gi, " ")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s*\(\d+\)\s*$/, "")
    .trim();
  t = t.replace(/^(\d+\.\s*)/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function guessType(titre: string): string {
  const s = strip(titre).toLowerCase();
  if (/\bloi\b|loi_/.test(s)) return "loi";
  if (/\bdecret\b|fondation dec/.test(s)) return "decret";
  if (/arrete|agrement|retrait|changement denomination|modification denomination|mise en place/.test(s)) return "arrete";
  if (/instruction|circulaire/.test(s)) return "circulaire";
  if (/decision|\bavis\b/.test(s)) return "decision";
  if (/reglement|reg num|traite|acte uniforme/.test(s)) return "reglement";
  return "autre";
}

function normYear(y: string): string {
  if (y.length === 4) return y;
  const n = parseInt(y, 10);
  return String(n >= 50 ? 1900 + n : 2000 + n);
}

const KEYWORD = "(?:loi(?:\\s+(?:organique|uniforme))?|d[ée]cret|arr[êe]t[ée](?:\\s+(?:minist[ée]riel|interminist[ée]riel))?|instruction|circulaire|d[ée]cision|r[èe]glement|avis)";
const ANCHOR = new RegExp(`\\b${KEYWORD}\\s*(?:n\\s*[°o]\\s*\\.?|num[ée]ro)\\s*([0-9][\\w\\-\\/.]*)`, "i");

function normNumero(raw: string): string {
  const r = raw.replace(/[.,;:]+$/, "").replace(/[_‐–]/g, "-");
  const m = r.match(/^(\d{4}|\d{2})[-/](\d{1,4})$/);
  return m ? `${normYear(m[1])}-${m[2].padStart(2, "0")}` : r;
}

/// Numéro DU texte lui-même : ancré sur « Loi n° … », « Arrêté n° … »
/// (évite de prendre le numéro d'un texte simplement cité).
function extractNumero(s: string): { numero: string; end: number } | null {
  const m = ANCHOR.exec(s.normalize("NFC"));
  return m ? { numero: normNumero(m[1]), end: m.index + m[0].length } : null;
}

const DATE_RE = /\b(?:du\s+)?(\d{1,2}|1er)\s*(?:er)?\s+(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)\s+(\d{4})/i;

function extractDate(s: string): string | null {
  const m = strip(s).toLowerCase().match(DATE_RE);
  if (!m) return null;
  const d = m[1] === "1er" ? "01" : m[1].padStart(2, "0");
  return `${m[3]}-${MONTHS[m[2]]}-${d}`;
}

/// Titre officiel depuis l'en-tête du texte (« Décret n° 2008-1366 du
/// 28 novembre 2008 relatif … ») ; sinon null (repli : nom de fichier).
function titleFromText(head: string): string | null {
  const flat = head.normalize("NFC").replace(/\s+/g, " ").slice(0, 900);
  const m = new RegExp(`\\b(${KEYWORD}\\s*(?:n\\s*[°o]\\s*\\.?|num[ée]ro)\\s*[0-9][^.]{10,240}?)(?=\\.\\s|\\s(?:Le|LE|Vu|VU|Article|ARTICLE|TITRE|Chapitre)\\b|$)`, "i").exec(flat);
  if (!m) return null;
  const t = m[1].trim();
  return t.length >= 30 && !/\bvu\b/i.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : null;
}

function guessMatiere(s: string): string {
  const t = strip(s).toLowerCase();
  if (/imp[oô]t|fiscal|cgi|taxe/.test(t)) return "fiscal";
  if (/blanchiment|terrorisme/.test(t)) return "penal";
  return "commercial";
}

/* ------------------------------------------------------------------ */
/* Détection de doublons                                                */
/* ------------------------------------------------------------------ */

const norm = (s: string) => strip(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function shingles(text: string, n = 5, maxWords = 700): Set<string> {
  const words = norm(text).split(" ").slice(0, maxWords);
  const out = new Set<string>();
  for (let i = 0; i + n <= words.length; i++) out.add(words.slice(i, i + n).join(" "));
  return out;
}

/// Similarité de Jaccard (|A∩B| / |A∪B|) : un arrêté court qui CITE une
/// loi n'est pas un doublon de cette loi (contrairement à la simple
/// « inclusion » qui le signalerait à tort).
function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of s) if (l.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/// Part de A contenue dans B (sert à repérer une notice quasi vide
/// reprise dans un texte complet).
function containment(a: Set<string>, b: Set<string>): number {
  if (!a.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / a.size;
}

interface CorpusDoc { id: string; source: string; type: string; numero: string | null; titre: string; len: number; sh: Set<string> }

async function loadCorpus(): Promise<CorpusDoc[]> {
  const rows = await publicPrisma.$queryRawUnsafe<any[]>(
    `SELECT id, source, type, numero, titre, COALESCE(length(texte),0) AS len, left(texte, 6000) AS head
     FROM legal_documents WHERE actif`
  );
  return rows.map((r) => ({
    id: r.id, source: r.source, type: r.type, numero: r.numero, titre: r.titre, len: Number(r.len),
    sh: shingles(r.head || ""),
  }));
}

/* ------------------------------------------------------------------ */
/* Main                                                                 */
/* ------------------------------------------------------------------ */

async function listMedia(): Promise<WpMedia[]> {
  const all: WpMedia[] = [];
  for (let page = 1; page < 10; page++) {
    const { body, res } = await fetchPolite(
      `${API}?per_page=100&page=${page}&mime_type=application/pdf&_fields=id,date,slug,title,source_url`,
      jar, { delay: DELAY, retries: 3, accept: "application/json" }
    );
    if (!res.ok) break;
    const items = JSON.parse(body as string) as WpMedia[];
    if (!items.length) break;
    all.push(...items);
    if (items.length < 100) break;
  }
  return all;
}

async function main() {
  const media = (await listMedia()).filter((m) => {
    const t = decodeEntities(m.title.rendered).normalize("NFC");
    return INCLUDE.test(t) && !EXCLUDE.test(t);
  });
  console.log(`DRS-SFD : ${media.length} PDF candidats (textes juridiques).`);

  const corpus = await loadCorpus();
  console.log(`Corpus : ${corpus.length} documents actifs chargés pour la détection de doublons.`);

  // Déjà ingérés (y compris titres curés / textes OCRisés) : on n'y touche pas.
  const known = new Set(
    (await publicPrisma.legalDocument.findMany({ where: { source: "drs-sfd" }, select: { externalId: true } }))
      .map((d) => d.externalId)
  );
  const seenHash = new Map<string, string>();
  const seenShingles: { sh: Set<string>; label: string }[] = [];
  const stats = { created: 0, enriched: 0, dupCorpus: 0, dupBatch: 0, scans: 0, errors: 0 };
  let done = 0;

  for (const m of media) {
    if (done >= LIMIT) break;
    if (known.has(`drs-${m.id}`)) continue;
    done++;
    const titreRaw = decodeEntities(m.title.rendered);
    const label = `[${m.id}] ${titreRaw.slice(0, 70)}`;
    try {
      await sleep(DELAY);
      const { body } = await fetchPolite(m.source_url, jar, { delay: 0, binary: true, retries: 2 });
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body as ArrayBuffer);
      const hash = createHash("sha1").update(buf).digest("hex");
      if (seenHash.has(hash)) {
        console.log(`  = ${label} → copie exacte de ${seenHash.get(hash)}`);
        stats.dupBatch++;
        continue;
      }
      seenHash.set(hash, String(m.id));

      const raw = await pdfToText(buf);
      const pages = Math.max(1, ...[...raw.matchAll(/--\s*\d+\s+of\s+(\d+)\s*--/g)].map((x) => parseInt(x[1], 10)));
      let texte = raw.replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
      // Couche texte quasi vide (en-têtes de pages seuls) = scan.
      const isScan = texte.length < 500 || texte.length / pages < 500;
      if (isScan) texte = "";
      const head = texte.slice(0, 1500);
      const fileTitre = humanize(titreRaw);
      // Le type vient du nom de fichier (fiable) ; le titre/numéro de
      // l'en-tête n'est retenu que s'il est du même type (sinon c'est un
      // texte simplement cité : « instruction … vu le règlement n° … »).
      const fileType = guessType(fileTitre);
      let fromText = titleFromText(head);
      if (fromText && fileType !== "autre" && guessType(fromText) !== fileType) fromText = null;
      const titre = fromText || fileTitre;
      const type = fileType !== "autre" ? fileType : guessType(fromText || fileTitre);
      const headFlat = head.normalize("NFC").replace(/\s+/g, " ").slice(0, 900);
      const nmHead = fromText ? extractNumero(fromText) && extractNumero(headFlat) : null;
      const fileNum = fileTitre.match(/\b(?:loi|d[ée]cret)[\s_-]*(?:n\s*[°o]?\s*)?(\d{2,4})[-_/](\d{1,4})\b/i);
      const numero =
        (extractNumero(fileTitre) || nmHead)?.numero ??
        (fileNum ? normNumero(`${fileNum[1]}-${fileNum[2]}`) : null);
      const dateAdoption =
        extractDate(fileTitre) || extractDate(fromText || "") ||
        (nmHead ? extractDate(headFlat.slice(nmHead.end, nmHead.end + 200)) : null);

      const sh = shingles(texte);
      let verdict: "new" | "dup" | "enrich" = "new";
      let target: CorpusDoc | undefined;

      if (!isScan) {
        let best = 0;
        for (const c of corpus) {
          const o = overlap(sh, c.sh);
          if (o > best) { best = o; target = c; }
        }
        // Les arrêtés d'agrément (courts) partagent un gabarit : seuil élevé.
        const thr = texte.length < 8000 ? 0.85 : 0.45;
        if (best >= thr && target) {
          verdict = target.len * 2 < texte.length && texte.length > 1500 ? "enrich" : "dup";
        } else {
          target = undefined;
          // notice existante quasi vide reprise dans ce texte complet
          const thin = corpus.find((c) => c.len > 0 && c.len < 600 && c.sh.size >= 8 && containment(c.sh, sh) >= 0.6);
          if (thin && texte.length > 1500) { verdict = "enrich"; target = thin; }
        }
        if (verdict === "new") {
          const bd = seenShingles.find((b) => overlap(sh, b.sh) >= thr);
          if (bd) { console.log(`  = ${label} → même texte que ${bd.label} (lot)`); stats.dupBatch++; continue; }
        }
      }
      if (verdict === "new" && numero) {
        const same = corpus.find((c) => c.numero === numero && c.type === type && c.len > 600);
        if (same) { verdict = "dup"; target = same; }
      }

      if (verdict === "dup") {
        console.log(`  = ${label} → déjà au corpus (${target!.source} « ${target!.titre.slice(0, 50)} »)`);
        stats.dupCorpus++;
        continue;
      }
      if (verdict === "enrich" && target) {
        console.log(`  ↑ ${label} → enrichit la notice ${target.id.slice(0, 8)} (${texte.length} car.)`);
        if (!DRY_RUN) {
          await publicPrisma.legalDocument.update({
            where: { id: target.id },
            data: { texte, metadata: { pdfUrl: m.source_url, enrichedFrom: "drs-sfd" } as any },
          });
        }
        stats.enriched++;
        continue;
      }

      const doc: LegalDocInput = {
        type,
        numero,
        titre,
        resume: `${titre}. Texte réglementaire publié par la DRS-SFD (Ministère des Finances — microfinance / systèmes financiers décentralisés).`,
        texte: texte || null,
        juridiction: "Sénégal — DRS-SFD (Ministère des Finances)",
        matiere: guessMatiere(titre),
        source: "drs-sfd",
        externalId: `drs-${m.id}`,
        sourceUrl: m.source_url,
        statut: "inconnu",
        langue: "fr",
        dateAdoption,
        tags: ["drs-sfd", "microfinance", "sfd", type],
        metadata: { pdfUrl: m.source_url, wpId: m.id, ...(isScan ? { ocrNeeded: true } : {}) },
      };
      console.log(`  + ${label} → ${type}${numero ? " " + numero : ""}${dateAdoption ? " (" + dateAdoption + ")" : ""}${isScan ? " [scan → OCR]" : ` ${texte.length} car.`}`);
      if (!DRY_RUN) await upsertLegalDocument(doc);
      stats.created++;
      if (isScan) stats.scans++;
      if (!isScan) seenShingles.push({ sh, label });
    } catch (e) {
      stats.errors++;
      console.error(`  ERREUR ${label} : ${(e as Error).message}`);
    }
  }
  console.log(`\nTerminé${DRY_RUN ? " (dry-run)" : ""} : ${JSON.stringify(stats)}`);
  await publicPrisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
