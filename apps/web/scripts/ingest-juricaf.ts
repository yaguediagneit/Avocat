// ============================================================
// ingest-juricaf.ts — ingestion de la jurisprudence JURICAF
// (juricaf.org), principally les décisions de la Cour suprême
// et du Conseil constitutionnel du Sénégal.
//
// Sources utilisées :
//   - flux RSS par collection : /recherche/+/facet_<critère>?format=rss
//     (30 décisions les plus récentes par collection)
//   - pages détail /arret/<SLUG> : texte intégral, métadonnées,
//     URN:LEX, matière.
//
// Limites assumées (robots.txt JURICAF) :
//   - la pagination (?page=) est interdite par robots.txt → pas de
//     crawl exhaustif des 11 580 décisions ;
//   - les critères de recherche par URL (/recherche/date_arret:…)
//     renvoient HTTP 500 côté serveur.
//   → pour un rattrapage historique, fournir la liste des URLs
//     via --urls-file (une URL /arret/… par ligne).
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-juricaf.ts \
//     [--pays "Sénégal,OHADA,CEDEAO"] [--juridictions "Cour suprême"] \
//     [--all-senegal] [--urls-file liste.txt] [--limit 100] \
//     [--delay 800] [--dry-run] [--out fichier.json]
//
//   --pays : collections pays à moissonner (RSS global par pays,
//     ex. OHADA = 1 323 décisions CCJA, CEDEAO, UEMOA, CEMAC…).
//     Sans --pays : collections juridictions sénégalaises
//     (ou --all-senegal pour la collection globale).
// ============================================================
import { readFileSync, existsSync } from "fs";
import {
  loadEnv, arg, has, sleep, fetchPolite, extractBlock,
  upsertLegalDocument, IngestWriter, LegalDocInput,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";

loadEnv();

const BASE = "https://juricaf.org";
const DELAY = parseInt(arg("delay") || "800", 10);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const DRY_RUN = has("dry-run");
const OUT = arg("out");
const URLS_FILE = arg("urls-file");
const ALL_SENEGAL = has("all-senegal");
const PAYS = arg("pays")
  ? arg("pays")!.split(",").map((s) => s.trim()).filter(Boolean)
  : null;

// Collections par juridiction (facet_pays_juridiction).
// Format du facet : "Sénégal_|_Cour suprême" (| = séparateur).
const JURIDICTIONS_DEFAULT = [
  "Cour suprême",
  "Conseil constitutionnel",
  "Cour de cassation",
  "Tribunal de grande instance",
  "Cour d'appel",
  "Cour de répression de l'enrichissement illicite",
  "Tribunal de première instance",
  "Tribunal régional",
];

const writer = new IngestWriter(DRY_RUN, OUT);
const jar: Jar = { cookies: new Map() };
const seen = new Set<string>();

/* ------------------------------------------------------------------ */
/* Découverte des URLs via RSS                                         */
/* ------------------------------------------------------------------ */

function facetUrl(pays: string, juridiction?: string): string {
  let path = `/recherche/+/facet_pays%3A${encodeURIComponent(pays)}`;
  if (juridiction) {
    const facet = `${pays}_|_${juridiction}`.replace(/ /g, "_").normalize("NFC");
    path += `,facet_pays_juridiction%3A${encodeURIComponent(facet)}`;
  }
  return `${BASE}${path}?format=rss`;
}

interface RssItem {
  url: string;
  titre: string;
  date?: string;
}

function parseRss(xml: string): RssItem[] {
  const items: RssItem[] = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const link = block.match(/<link>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/link>/)?.[1]?.trim();
    const titre = block.match(/<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/)?.[1]?.trim();
    const date = block.match(/<pubDate>(.*?)<\/pubDate>/)?.[1]?.trim();
    if (link?.includes("/arret/")) items.push({ url: link.replace(/^http:/, "https:"), titre: titre || "", date });
  }
  return items;
}

async function collectRssUrls(pays = "Sénégal", juridiction?: string): Promise<string[]> {
  const url = facetUrl(pays, juridiction);
  const { body, res } = await fetchPolite(url, jar, { delay: DELAY, retries: 2 });
  if (!res.ok) throw new Error(`RSS ${res.status} (${juridiction || pays})`);
  const xml = body as string;
  const total = xml.match(/total de (\d+) r.sultats/)?.[1];
  const items = parseRss(xml);
  const urls = items.map((i) => i.url);
  console.log(
    `  RSS ${juridiction || pays} : ${items.length} item(s) / total ${total ?? "?"}`
  );
  return urls;
}

/* ------------------------------------------------------------------ */
/* Parsing page détail                                                  */
/* ------------------------------------------------------------------ */

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

const MOIS: Record<string, string> = {
  janvier: "01", "février": "02", mars: "03", avril: "04", mai: "05", juin: "06",
  juillet: "07", "août": "08", septembre: "09", octobre: "10", novembre: "11", "décembre": "12",
};

/// « 27 novembre 2024 » → « 2024-11-27 »
function dateFrToIso(s: string): string | null {
  const m = s.match(/(\d{1,2})\s+([a-zéû]+)\s+(\d{4})/i);
  if (!m) return null;
  const mois = MOIS[m[2].toLowerCase()];
  if (!mois) return null;
  return `${m[3]}-${mois}-${m[1].padStart(2, "0")}`;
}

/// « 27/11/2024 » → « 2024-11-27 »
function dateSlashToIso(s: string): string | null {
  const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

const MATIERE_MAP: [RegExp, string][] = [
  [/sociale|travail|employ/i, "social"],
  [/p[ée]nale|criminelle/i, "penal"],
  [/commerciale|commercial/i, "commercial"],
  [/administrative|administratif/i, "administratif"],
  [/fiscale|fiscal/i, "fiscal"],
  [/constitutionnelle|constitutionnel/i, "constitutionnel"],
  [/[ée]lectorale|[ée]lections/i, "electoral"],
  [/civile|civil/i, "civil"],
];

function mapMatiere(matiereRaw: string | null): string | null {
  if (!matiereRaw) return null;
  for (const [re, code] of MATIERE_MAP) if (re.test(matiereRaw)) return code;
  return "autre";
}

async function parseArretPage(url: string): Promise<LegalDocInput | null> {
  const { body, res } = await fetchPolite(url, jar, { delay: DELAY, retries: 2 });
  if (!res.ok) throw new Error(`détail ${res.status}`);
  const html = body as string;
  if (html.includes("anubis_challenge")) throw new Error("challenge Anubis non résolu");

  // Titre : <h1 id="titre">… | Sénégal, Cour suprême, 27 novembre 2024, 40</h1>
  const h1 = html.match(/<h1[^>]*id="titre"[^>]*>([\s\S]*?)<\/h1>/)?.[1] || "";
  const titre = stripTags(h1)
    .replace(/\s+/g, " ")
    .replace(/^\|+\s*/, "")
    .replace(/\s*\|\s*/g, " — ")
    .trim();
  if (!titre) return null;

  // Bloc droit : juridiction, numéro, date, URN:LEX
  const blocDroit = html.slice(html.indexOf('class="col-lg-4'));
  // « Juridiction : <span><a href=…>Cour suprême</a></span><br>Numéro… »
  const jurSeg =
    blocDroit.match(/Juridiction\s*:\s*([\s\S]*?)(?:<br|Numéro|Date de la|Origine)/i)?.[1] || "";
  // Le segment peut contenir « Tribunal : … » et « Formation : … »
  // accolés sans sauter de ligne après stripTags : on les isole.
  const jurTexte = stripTags(jurSeg).replace(/\s+/g, " ").trim();
  const jurClean = jurTexte
    .replace(/\s*(Tribunal|Formation)\s*:\s*/g, " ‖ ")
    .split(" ‖ ")
    .map((p) => p.trim())
    .filter(Boolean)
    // Écarte les redondances (« TGI » préfixe de « TGI hors classe… »)
    .filter(
      (p, _i, arr) =>
        !arr.some((q) => q !== p && q.toLowerCase().startsWith(p.toLowerCase()))
    );
  const juridiction = jurClean.length ? jurClean.join(" — ") : null;
  const numeroArret = blocDroit.match(/Numéro d'arrêt\s*:\s*([^<\n]+)/)?.[1]?.trim() || null;
  const dateDecision =
    blocDroit.match(/Date de la décision\s*:\s*<span[^>]*>([^<]+)<\/span>/)?.[1]?.trim() ||
    html.match(/itemprop="dateCreated"[^>]*>([^<]+)</)?.[1]?.trim() ||
    null;
  const urn = html.match(/urn:lex;[^\s<"']+/)?.[0] || null;

  // Texte intégral
  const texte = extractBlock(html, /<article id="textArret">/, "</article>");
  if (!texte || texte.length < 50) return null;

  // Matière : « MATIÈRE : Sociale », « MATIÈRE CONSTITUTIONNELLE »
  const matiereRaw =
    texte.match(/MATI[ÈE]RE\s*:?\s*([A-Za-zÀ-ÿ]{3,}(?:\s+[A-Za-zÀ-ÿ]{3,}){0,2})/i)?.[1]?.trim() || null;

  const dateIso =
    (dateDecision && (dateSlashToIso(dateDecision) || dateFrToIso(dateDecision))) ||
    dateFrToIso(titre) ||
    null;

  const slug = url.split("/arret/")[1]?.replace(/\/$/, "") || url;

  return {
    type: "jurisprudence",
    numero: numeroArret || (urn ? urn.split(";").pop() : null),
    titre,
    resume: null,
    texte,
    juridiction,
    matiere: mapMatiere(matiereRaw),
    source: "juricaf",
    externalId: urn || slug,
    sourceUrl: url,
    statut: "en_vigueur",
    langue: "fr",
    dateAdoption: dateIso,
    datePublication: dateIso,
    tags: ["juricaf", ...(juridiction ? [juridiction] : [])].filter(Boolean),
    metadata: {
      urnLex: urn,
      numeroArret,
      matiereRaw,
      slug,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function ingestUrl(url: string) {
  if (seen.has(url) || writer.stats.created + writer.stats.updated + writer.stats.skipped >= LIMIT) return;
  seen.add(url);
  try {
    const doc = await parseArretPage(url);
    if (!doc) {
      writer.stats.skipped++;
      return;
    }
    if (DRY_RUN) {
      writer.docs.push(doc);
      writer.stats.created++;
    } else {
      await upsertLegalDocument(doc);
      writer.stats.created++;
    }
    if (writer.stats.created % 10 === 0)
      console.log(`  … ${writer.stats.created} décision(s) ingérée(s)`);
  } catch (e) {
    writer.stats.errors++;
    console.error(`  ERREUR ${url} : ${(e as Error).message}`);
  }
}

async function main() {
  const urls: string[] = [];

  if (URLS_FILE && existsSync(URLS_FILE)) {
    for (const line of readFileSync(URLS_FILE, "utf8").split("\n")) {
      const u = line.trim();
      if (u && !u.startsWith("#")) urls.push(u.startsWith("http") ? u : `${BASE}${u}`);
    }
    console.log(`${urls.length} URL(s) depuis ${URLS_FILE}`);
  }

  const juridictions = arg("juridictions")
    ? arg("juridictions")!.split(",").map((s) => s.trim()).filter(Boolean)
    : ALL_SENEGAL
      ? []
      : JURIDICTIONS_DEFAULT;

  if (PAYS) {
    // Collections pays (Sénégal global + OHADA, CEDEAO, UEMOA…)
    for (const p of PAYS) {
      try {
        urls.push(...(await collectRssUrls(p)));
      } catch (e) {
        console.error(`  RSS ${p} : ${(e as Error).message}`);
      }
    }
  } else if (ALL_SENEGAL || !URLS_FILE) {
    if (ALL_SENEGAL) {
      urls.push(...(await collectRssUrls()));
    } else {
      for (const j of juridictions) {
        try {
          urls.push(...(await collectRssUrls("Sénégal", j)));
        } catch (e) {
          console.error(`  RSS ${j} : ${(e as Error).message}`);
        }
      }
    }
  }

  // Dédup + tri (plus récentes ou ordre fourni)
  const unique = [...new Set(urls)].slice(0, LIMIT);
  console.log(`${unique.length} URL(s) unique(s) à traiter.`);

  for (const url of unique) {
    if (writer.stats.created >= LIMIT) break;
    await ingestUrl(url);
  }

  await writer.finalize("juricaf");
  process.exit(writer.stats.errors > unique.length / 2 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
