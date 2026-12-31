// ============================================================
// ingest-viepublique.ts — ingestion des lois, décrets, arrêtés
// et circulaires publiés sur Vie-Publique.sn (portail officiel
// d'information sur la vie publique au Sénégal).
//
// API JSON ouverte :
//   GET /api/documents?page=N&limit=100&sortBy=-publish_date&type=<t>
// Types utiles : law (≈1 800), decree (≈260), ministerial_order
// (≈110), decision (≈600), code (≈60), circular (≈4),
// official_journal (≈4 800 — très lourd, n'activer qu'avec
// --types …,official_journal et idéalement --since AAAA-MM-JJ).
// Chaque document a un PDF joint : /docs/<file.id>/<filename>.
// Le texte est extrait quand le PDF a une couche texte
// (sinon notice seule conservée).
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-viepublique.ts \
//     [--types law,decree,ministerial_order,circular] \
//     [--since 2020-01-01] [--limit 200] [--delay 300] \
//     [--dry-run] [--out fichier.json] [--no-pdf]
// ============================================================
import {
  loadEnv, arg, has, sleep, fetchPolite, pdfToText,
  upsertLegalDocument, IngestWriter, LegalDocInput,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";

loadEnv();

const BASE = "https://www.vie-publique.sn";
const API = `${BASE}/api/documents`;
const DELAY = parseInt(arg("delay") || "300", 10);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const SINCE = arg("since"); // YYYY-MM-DD : ignore publish_date < SINCE
const TYPES = (arg("types") || "law,decree,ministerial_order,circular")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const NO_PDF = has("no-pdf");
const DRY_RUN = has("dry-run");
const OUT = arg("out");

const TYPE_MAP: Record<string, string> = {
  law: "loi",
  decree: "decret",
  ministerial_order: "arrete",
  circular: "circulaire",
  official_journal: "autre",
  treaty: "reglement",
  /// Collection « codes » consolidés (CPP, protection des données…).
  code: "autre",
  /// Décisions des autorités (ARTP, CRSE, sanctions, agréments…).
  decision: "decision",
};

const writer = new IngestWriter(DRY_RUN, OUT);
const jar: Jar = { cookies: new Map() };

interface VpDoc {
  id: number;
  title: string;
  slug: string;
  type: string;
  publish_date?: string;
  date_created?: string;
  description?: string;
  family?: string;
  file?: { id: string; type: string; filesize?: string; filename_download?: string };
}

interface VpPage {
  documents: VpDoc[];
  totalDocuments: number;
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

async function fetchPage(type: string, page: number): Promise<VpPage> {
  const url = `${API}?page=${page}&limit=100&sortBy=-publish_date&type=${type}`;
  const { body, res } = await fetchPolite(url, jar, {
    delay: DELAY,
    retries: 3,
    accept: "application/json",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} pour ${url}`);
  return JSON.parse(body as string) as VpPage;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;|&#8217;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

/// « Loi n°2026-09 portant création… » → numero "2026-09".
function extractNumero(titre: string, type: string): string | null {
  const t = titre.normalize("NFD").replace(/[̀-ͯ]/g, "");
  const m = t.match(/(?:n[°o]\.?\s*|numero\s+|n\s+)(\d{4})\s*[-/]\s*(\d{1,4})\b/i)
    || t.match(/\b(\d{4})\s*[-/]\s*(\d{1,4})\b/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}`;
  return null;
}

/// Matière depuis le titre + description.
function guessMatiere(texte: string): string | null {
  const s = texte.toLowerCase();
  if (/p.nal|penal|prison|d.lit|infraction|gendarmerie|police/.test(s)) return "penal";
  if (/famil|enfant|mariage|divorce|nationalit|filiation|tutelle/.test(s)) return "civil";
  if (/travail|retraite|pension|emploi|syndicat|s.cu.social|social/.test(s)) return "social";
  if (/imp.t|fiscal|douane|tva|contribution|budget|domaine|patrimoine/.test(s)) return "fiscal";
  if (/entreprise|commerce|soci.t|ohada|ccja|banque|assurance|march|concurrence/.test(s))
    return "commercial";
  if (/constitution|referendum|conseil constitutionnel|libert|droit de l.homme|droits humains/.test(s))
    return "constitutionnel";
  if (/elect|suffrage|parti politique|commission .lectorale/.test(s)) return "electoral";
  if (/administration|fonction publique|d.concentration|territorial|collectivit|organisation de l.etat/.test(s))
    return "administratif";
  return null;
}

async function processDoc(d: VpDoc): Promise<LegalDocInput | null> {
  const titre = decodeEntities(d.title || "").replace(/\s*–\s*République du Sénégal\s*$/i, "").trim();
  if (!titre) return null;
  const type = TYPE_MAP[d.type] || "autre";
  const pdfUrl = d.file?.id
    ? `${BASE}/docs/${d.file.id}/${encodeURIComponent(d.file.filename_download || d.slug + ".pdf")}`
    : null;

  let texte: string | null = null;
  if (pdfUrl && !NO_PDF) {
    try {
      const { body } = await fetchPolite(pdfUrl, jar, {
        delay: 0,
        binary: true,
        retries: 2,
      });
      texte = (await pdfToText(body as ArrayBuffer)) || null;
    } catch {
      /* PDF indisponible : notice seule */
    }
  }

  return {
    type,
    numero: extractNumero(titre, d.type),
    titre,
    resume: d.description || (texte ? texte.slice(0, 500) : titre),
    texte,
    juridiction: "Sénégal — Vie-Publique.sn",
    matiere: guessMatiere(`${titre} ${d.description || ""}`),
    source: "vie-publique",
    externalId: `vp-${d.id}`,
    sourceUrl: `${BASE}/documents/${d.id}/${d.slug}`,
    statut: "inconnu",
    langue: "fr",
    dateAdoption: d.publish_date || null,
    datePublication: d.publish_date || null,
    tags: ["vie-publique", d.type, d.family || ""].filter(Boolean),
    metadata: {
      vpId: d.id,
      slug: d.slug,
      vpType: d.type,
      family: d.family,
      pdfUrl,
      filesize: d.file?.filesize,
    },
  };
}

async function main() {
  console.log(`Vie-Publique.sn — types : ${TYPES.join(", ")}`);
  if (SINCE) console.log(`  depuis le ${SINCE}`);
  if (NO_PDF) console.log("  mode --no-pdf : notices seules (pas de téléchargement)");

  let total = 0;
  for (const type of TYPES) {
    let page = 1;
    for (;;) {
      const data = await fetchPage(type, page);
      if (!data.documents?.length) break;
      console.log(`  ${type} p${page}/${data.pagination.totalPages} — ${data.documents.length} doc(s)`);
      for (const d of data.documents) {
        if (SINCE && d.publish_date && d.publish_date < SINCE) {
          // tri -publish_date : on peut arrêter ce type
          page = data.pagination.totalPages + 1;
          break;
        }
        if (total >= LIMIT) break;
        total++;
        const label = `[${total}] ${d.title.slice(0, 70)}`;
        try {
          const doc = await processDoc(d);
          if (!doc) {
            writer.stats.skipped++;
            continue;
          }
          if (DRY_RUN) {
            writer.docs.push(doc);
            writer.stats.created++;
          } else {
            await upsertLegalDocument(doc);
            writer.stats.created++;
          }
          if (total % 25 === 0) console.log(`  … ${label}`);
        } catch (e) {
          writer.stats.errors++;
          console.error(`  ERREUR ${label} : ${(e as Error).message}`);
        }
      }
      if (total >= LIMIT || page >= data.pagination.totalPages) break;
      if (SINCE && data.documents.some((d) => d.publish_date && d.publish_date < SINCE)) break;
      page++;
    }
    if (total >= LIMIT) break;
  }

  await writer.finalize("vie-publique");
  await (await import("../lib/prisma")).publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
