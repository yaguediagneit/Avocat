// ============================================================
// ingest-primature.ts — ingestion du catalogue « Lois et
// Règlements » du site de la Primature (primature.sn).
//
// Le site (Drupal) publie une page par texte sous
//   /publications/lois-et-reglements/<slug>
// avec parfois des PDF joints (/sites/default/files/*.pdf).
// La plupart des pages ne contiennent que la notice (titre,
// référence JORS) : on ingère alors les métadonnées seules ;
// quand un PDF est présent, son texte est extrait.
//
// Pages explorées :
//   /publications/lois-et-reglements (hub)
//   /publications/lois-et-reglements/codes
//   /publications/lois-et-reglements/lois-et-decrets
//   /publications/lois-et-reglements/constitution-du-senegal
//   /publications/lois-et-reglements/traites-et-accords-internationaux
//   /publications/lois-et-reglements/conventions-minieres
//   /lois-et-decrets/arretes (terme de taxonomie)
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-primature.ts \
//     [--limit 200] [--delay 600] [--dry-run] [--out fichier.json]
// ============================================================
import {
  loadEnv, arg, has, sleep, fetchPolite, htmlToText, pdfToText,
  upsertLegalDocument, IngestWriter, LegalDocInput,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";

loadEnv();

const BASE = "https://primature.sn";
const DELAY = parseInt(arg("delay") || "600", 10);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const DRY_RUN = has("dry-run");
const OUT = arg("out");

const SEED_PAGES = [
  "/publications/lois-et-reglements",
  "/publications/lois-et-reglements/codes",
  "/publications/lois-et-reglements/lois-et-decrets",
  "/publications/lois-et-reglements/constitution-du-senegal",
  "/publications/lois-et-reglements/traites-et-accords-internationaux",
  "/publications/lois-et-reglements/conventions-minieres",
  "/lois-et-decrets/arretes",
];

/// Slugs qui sont des hubs, pas des documents.
const HUB_SLUGS = new Set([
  "", "codes", "lois-et-decrets", "constitution-du-senegal",
  "traites-et-accords-internationaux", "conventions-minieres",
  "mises-jour-de-la-constitution",
  "constitution-du-senegal-historique",
]);

const writer = new IngestWriter(DRY_RUN, OUT);
const jar: Jar = { cookies: new Map() };
const seen = new Set<string>();

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;|&#8217;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/// Type de document déduit du titre.
function guessType(titre: string, slug: string): string {
  const s = `${titre} ${slug}`.toLowerCase();
  if (/constitution/.test(s)) return "constitution";
  if (/\bloi\b|loi organique|loi n/.test(s)) return "loi";
  if (/d.cr.t/.test(s)) return "decret";
  if (/arr.t/.test(s)) return "arrete";
  if (/code\b|codes\b/.test(s)) return "loi"; // les codes sont des lois codifiées
  if (/circulaire/.test(s)) return "circulaire";
  if (/r.glement|trait|convention|accord/.test(s)) return "reglement";
  return "autre";
}

/// « LOI N° 2001-03 DU 22 JANVIER 2001 … », « Décret n° 2024-1981 … »
/// « Décret n° 2024-970 … » (format année-séquence)
function extractNumero(titre: string, slug: string): string | null {
  // 1) titre : conserve les tirets (« 2001-03 », « 2024-970 »)
  const t = titre.normalize("NFD").replace(/[̀-ͯ]/g, "");
  let m = t.match(/(\d{4})\s*[-/]\s*(\d{1,4})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}`;
  // 2) slug : tirets → espaces (« decret-ndeg-2024-970-… »)
  const s = slug.replace(/-/g, " ");
  m = s.match(/(\d{4})\s+(\d{1,4})\b/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}`;
  return null;
}

/* ------------------------------------------------------------------ */
/* Collecte des liens de documents                                     */
/* ------------------------------------------------------------------ */

const docPageRe = /href="\/publications\/lois-et-reglements\/([a-z0-9-]+)"/gi;

async function collectDocUrls(): Promise<{ pageUrl: string; seed: string }[]> {
  const found = new Map<string, string>();
  for (const seed of SEED_PAGES) {
    try {
      const { body, res } = await fetchPolite(`${BASE}${seed}`, jar, { delay: DELAY, retries: 2 });
      if (!res.ok) {
        console.log(`  ${seed} → HTTP ${res.status} (ignoré)`);
        continue;
      }
      const html = body as string;
      let m: RegExpExecArray | null;
      docPageRe.lastIndex = 0;
      while ((m = docPageRe.exec(html))) {
        const slug = m[1];
        if (!HUB_SLUGS.has(slug) && !found.has(slug)) {
          found.set(slug, `${BASE}/publications/lois-et-reglements/${slug}`);
        }
      }
      console.log(`  ${seed} : ${found.size} page(s) trouvée(s)`);
    } catch (e) {
      console.error(`  ${seed} : ${(e as Error).message}`);
    }
  }
  console.log(`${found.size} page(s) document au total.`);
  return [...found.entries()].map(([slug, url]) => ({ pageUrl: url, seed: slug }));
}

/* ------------------------------------------------------------------ */
/* Parsing d'une page document                                         */
/* ------------------------------------------------------------------ */

async function parseDocPage(pageUrl: string, seed: string): Promise<LegalDocInput | null> {
  const { body, res } = await fetchPolite(pageUrl, jar, { delay: DELAY, retries: 2 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = body as string;

  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] || "";
  const titre = stripTags(h1);
  if (!titre || titre.length < 5) return null;

  // PDF joints sur la page
  const pdfs: string[] = [];
  const re = /href="(\/sites\/default\/files\/[^"]+\.pdf[^"]*)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    pdfs.push(`${BASE}${m[1].replace(/&amp;/g, "&")}`);
  }

  // Corps de page : tous les blocs field--name-body (notice + texte)
  const corps = [...html.matchAll(/<div[^>]*field--name-body[^>]*>([\s\S]*?)<\/div>/g)]
    .map((b) => htmlToText(b[1]))
    .filter(Boolean)
    .join("\n\n");
  // Retirer les lignes de décor « © Primature »
  const notice = corps
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^©\s*Primature/i.test(l))
    .join("\n")
    .trim();

  // Texte depuis le(s) PDF joint(s)
  let texte = notice.length > 80 ? notice : "";
  for (const pdfUrl of pdfs.slice(0, 2)) {
    try {
      await sleep(300);
      const { body: pdfBuf } = await fetchPolite(pdfUrl, jar, { delay: 0, binary: true, retries: 1 });
      const t = await pdfToText(pdfBuf as ArrayBuffer);
      if (t.length > texte.length) texte = t;
    } catch {
      /* PDF illisible : on garde la notice */
    }
  }

  const slug = pageUrl.split("/").pop() || "";
  const type = guessType(titre, slug);
  const numero = extractNumero(titre, slug);
  const MOIS: Record<string, string> = {
    janvier: "01", "février": "02", mars: "03", avril: "04", "mai": "05", juin: "06",
    juillet: "07", "août": "08", septembre: "09", octobre: "10", novembre: "11", "décembre": "12",
  };
  const moisFr = (w: string) => MOIS[w.toLowerCase()] || null;
  let dateIso: string | null = null;
  // « Fait à Dakar, le 08 avril 2024 » ou « le 13 septembre 2024 »
  const corpsN = `${titre} ${notice}`.normalize("NFD").replace(/[̀-ͯ]/g, "");
  const dateCorps = corpsN.match(/(?:Fait|Prononc|adopt|sign)[^\n]{0,60}?le\s+(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})/i)
    || corpsN.match(/\ble\s+(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})\b/);
  if (dateCorps) {
    const mois = moisFr(dateCorps[2]);
    if (mois) dateIso = `${dateCorps[3]}-${mois}-${dateCorps[1].padStart(2, "0")}`;
  }
  if (!dateIso) {
    const dateMatch = titre.match(/(\d{1,2})\s+(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\s+(\d{4})/i);
    if (dateMatch) {
      const mois = moisFr(dateMatch[2]);
      if (mois) dateIso = `${dateMatch[3]}-${mois}-${dateMatch[1].padStart(2, "0")}`;
    }
  }
  if (!dateIso && numero && /^\d{4}-/.test(numero)) dateIso = `${numero.slice(0, 4)}-01-01`;

  return {
    type,
    numero,
    titre,
    resume: notice.slice(0, 500) || titre,
    texte: texte || null,
    juridiction: "Sénégal — Primature",
    matiere: null,
    source: "primature",
    externalId: pageUrl,
    sourceUrl: pageUrl,
    statut: "inconnu",
    langue: "fr",
    dateAdoption: dateIso,
    datePublication: dateIso,
    tags: ["primature", slug],
    metadata: {
      seed,
      pdfs,
      notice,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  console.log("Primature — exploration des pages « Lois et Règlements »…");
  const pages = await collectDocUrls();
  const todo = pages.slice(0, LIMIT);
  console.log(`${todo.length} page(s) à traiter.`);

  for (let i = 0; i < todo.length; i++) {
    const { pageUrl, seed } = todo[i];
    if (seen.has(pageUrl)) continue;
    seen.add(pageUrl);
    const label = `[${i + 1}/${todo.length}] ${pageUrl.split("/").pop()}`;
    try {
      const doc = await parseDocPage(pageUrl, seed);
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
      if (writer.stats.created % 10 === 0) console.log(`  … ${label}`);
    } catch (e) {
      writer.stats.errors++;
      console.error(`  ERREUR ${label} : ${(e as Error).message}`);
    }
  }

  await writer.finalize("primature");
  await (await import("../lib/prisma")).publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
