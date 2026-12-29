// ============================================================
// ingest-justice.ts — ingestion des textes législatifs publiés
// par le Ministère de la Justice (justice.sec.gouv.sn).
//
// Le site est un WordPress dont l'API REST est ouverte :
//   /wp-json/wp/v2/media?media_type=application&per_page=100
// liste toutes les pièces jointes (PDF). On filtre les PDF à
// vocation juridique par mots-clés dans le nom/titre (loi,
// décret, arrêté, code, règlement, traité, JO…), on télécharge
// chaque PDF et on en extrait le texte (pdf-parse).
//
// Les pages /publications/textes/<cat>/<sous-cat>/ ne servent
// que de complément : la médiathèque contient aussi des textes
// non référencés par les catégories (lois, décrets, arrêtés).
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-justice.ts \
//     [--limit 200] [--delay 500] [--dry-run] [--out fichier.json]
// ============================================================
import {
  loadEnv, arg, has, sleep, fetchPolite, pdfToText,
  upsertLegalDocument, IngestWriter, LegalDocInput,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";

loadEnv();

const BASE = "https://justice.sec.gouv.sn";
const API = `${BASE}/wp-json/wp/v2/media`;
const DELAY = parseInt(arg("delay") || "500", 10);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const DRY_RUN = has("dry-run");
const OUT = arg("out");

/// Mots-clés « texte juridique » sur le nom de fichier / titre.
/// Testées sur un libellé normalisé (minuscules, sans accents).
const LEGAL_RE =
  /loi|decret|d.cr.t|arr.t|code|r.glement|trait|convention|ordonnance|constitution|\bjo\b|journal officiel|acquit|caution|saisie|hypoth.|expulsion|nationalit|famille|travail|retraite|pension|notaire|huissier|avocat|magistr|justice|penal|civil|commercial|fiscal|imp.t|douane|elect|ohada|ccja|uemoa|cemac|banque|assurance|soci.t|sar|succession|donation|bail|societe|\bcocc\b|\bcpc\b|\bcpp\b|acte uniforme|mediation|conciliation/;

/// Mots-clés à exclure (documents administratifs non normatifs).
const NON_LEGAL_RE =
  /discours|communiqu|materiel|repartition|couverture|tableau|guide[-_ ]|pv[-_ ]|proces-verbal|erratum|snpe|lettre[-_ ]|budget|marche|fourniture|informatique|allocation|appel[-_ ]a[-_ ]candidature|vacance|concours|recrutement|rapport|revue|rac_|ra-minjust|lps_|interviews?|outils|ofnac|\bappui\b|cnaj|republique-du-senegal/i;

/// Minuscule + sans diacritiques, pour les tests regex.
function normLabel(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const writer = new IngestWriter(DRY_RUN, OUT);
const jar: Jar = { cookies: new Map() };

/* ------------------------------------------------------------------ */
/* Média WP : énumération des PDF                                       */
/* ------------------------------------------------------------------ */

interface WpMedia {
  id: number;
  date?: string;
  source_url?: string;
  title?: { rendered?: string };
  caption?: { rendered?: string };
  slug?: string;
}

async function listMedia(): Promise<WpMedia[]> {
  const all: WpMedia[] = [];
  for (let page = 1; page <= 10; page++) {
    const url = `${API}?media_type=application&per_page=100&page=${page}&orderby=date&order=desc`;
    const { body, res } = await fetchPolite(url, jar, {
      delay: DELAY,
      retries: 3,
      accept: "application/json",
    });
    if (!res.ok) break;
    const items = JSON.parse(body as string) as WpMedia[];
    if (!Array.isArray(items) || items.length === 0) break;
    all.push(...items);
    console.log(`  médiathèque page ${page} : ${items.length} pièce(s) (${all.length} au total)`);
    if (items.length < 100) break;
  }
  return all;
}

/* ------------------------------------------------------------------ */
/* Filtrage + métadonnées depuis le nom de fichier                      */
/* ------------------------------------------------------------------ */

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;|&#8217;|&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

function stripHtml(s?: string): string {
  return decodeEntities((s || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/// « Senegal_Loi-n°2018-13_27-Avril-2018_Repression_…pdf » →
/// « Senegal Loi n°2018-13 27-Avril-2018 Repression … »
function filenameToTitle(file: string): string {
  return decodeEntities(file.replace(/\.pdf$/i, ""))
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s*\.\./g, "")
    .trim();
}

function guessType(nom: string): string {
  const s = nom.toLowerCase();
  if (/constitution/.test(s)) return "constitution";
  if (/\bloi\b|lois\b|code\b|codes\b/.test(s)) return "loi";
  if (/d.cr.t/.test(s)) return "decret";
  if (/arr.t/.test(s)) return "arrete";
  if (/r.glement|trait|convention|\bohada\b|ccja|uemoa|cemac|acte[-_ ]?uniforme/.test(s)) return "reglement";
  if (/circulaire/.test(s)) return "circulaire";
  if (/\bjo\b|journal officiel/.test(s)) return "autre";
  return "autre";
}

/// Normalise une référence « n° 2020-1524 », « 2016-570 »,
/// « loi-98-23 » → "2020-1524" / "2016-570" / "1998-23".
function extractNumero(nom: string): string | null {
  const n = nom.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  let m = n.match(/(\d{4})\s*[-/]\s*(\d{1,4})\b/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}`;
  m = n.match(/\b(\d{2})-(\d{1,3})\b/);
  if (m) {
    const yy = parseInt(m[1], 10);
    if (yy >= 50) return `19${m[1]}-${m[2].padStart(2, "0")}`;
    if (yy <= 30) return `20${m[1]}-${m[2].padStart(2, "0")}`;
  }
  return null;
}

const MOIS: Record<string, string> = {
  janvier: "01", fevrier: "02", "février": "02", mars: "03", avril: "04",
  mai: "05", juin: "06", juillet: "07", aout: "08", "août": "08",
  septembre: "09", octobre: "10", novembre: "11", decembre: "12", "décembre": "12",
  jan: "01", feb: "02", "fév": "02", mar: "03", avr: "04", juil: "07",
  aou: "08", "aoû": "08", sep: "09", oct: "10", nov: "11", dec: "12", "déc": "12",
};

function moisFr(w: string): string | null {
  return MOIS[w.toLowerCase()] || null;
}

/// Date depuis le nom de fichier : « 27-Avril-2016 »,
/// « 17-juillet-2020 », « 30012014 » (jjmmaaaa), « 2014-1653 ».
function extractDate(nom: string, numero: string | null): string | null {
  const n = nom.normalize("NFD").replace(/[̀-ͯ]/g, "");
  let m =
    n.match(/(\d{1,2})[-_ ]([a-zA-Zéûô]+)[-_ ](\d{4})/) ||
    n.match(/([a-zA-Zéûô]+)[-_ ](\d{1,2})[-_ ,]+(\d{4})/) ||
    n.match(/\b(\d{2})(\d{2})(\d{4})\b/);
  if (m) {
    // jjmmaaaa ou jj-mois-aaaa
    if (/^\d{2}$/.test(m[1]) && /^\d{2}$/.test(m[2]) && /^\d{4}$/.test(m[3])) {
      const [jj, mm, aaaa] = [m[1], m[2], m[3]];
      if (+mm >= 1 && +mm <= 12 && +jj >= 1 && +jj <= 31)
        return `${aaaa}-${mm}-${jj}`;
    } else {
      // deux ordres possibles : g-m-A ou M-g-A
      const g1 = parseInt(m[1], 10), g2 = parseInt(m[3], 10);
      const mois1 = moisFr(m[2]);
      if (mois1 && g1 >= 1 && g1 <= 31)
        return `${g2}-${mois1}-${String(g1).padStart(2, "0")}`;
      // « Avril-27-2016 »
      const m2 = n.match(/([a-zA-Zéûô]+)[-_ ](\d{1,2})[-_ ,]+(\d{4})/);
      if (m2) {
        const mois = moisFr(m2[1]);
        if (mois) return `${m2[3]}-${mois}-${m2[2].padStart(2, "0")}`;
      }
    }
  }
  // Repli : année du numéro « 2020-1524 » → 2020-01-01
  if (numero && /^\d{4}-/.test(numero)) return `${numero.slice(0, 4)}-01-01`;
  return null;
}

/// Matière déduite des mots-clés du nom.
function guessMatiere(nom: string): string | null {
  const s = nom.toLowerCase();
  if (/p.nal|penal|prison|p.nitentiaire|garde[- ]a[- ]vue|gendarmerie/.test(s)) return "penal";
  if (/travail|retraite|pension|personnel|fonction publique|education surveill|enfant|famille|nationalit|civile|civil|obligation|notaire|huissier|mediation|conciliation|scci|sarl|soci.t|succession|donation|bail|voisinage|hypoth|saisie|expulsion|copropri.t|conseil sup.rieur|magistr/.test(s))
    return "civil";
  if (/ohada|ccja|uemoa|cemac|commercial|entreprise|banque|assurance|gaz|droit des affaires/.test(s))
    return "commercial";
  if (/fiscal|imp.t|douane|contribution|tvast|tva\b/.test(s)) return "fiscal";
  if (/elect|suffrage|parti politique/.test(s)) return "electoral";
  if (/administration|organisation judiciaire|d.concentration|etat|service ext.rieur/.test(s))
    return "administratif";
  if (/constitution|referendum/.test(s)) return "constitutionnel";
  return null;
}

/* ------------------------------------------------------------------ */
/* Document                                                             */
/* ------------------------------------------------------------------ */

async function parsePdf(
  media: WpMedia,
  file: string,
  pdfUrl: string
): Promise<LegalDocInput | null> {
  const { body } = await fetchPolite(pdfUrl, jar, {
    delay: 0,
    binary: true,
    retries: 2,
  });
  const texte = await pdfToText(body as ArrayBuffer);

  const titreBrut =
    stripHtml(media.title?.rendered) &&
    stripHtml(media.title?.rendered).length > 8
      ? stripHtml(media.title!.rendered)
      : filenameToTitle(file);
  const titre = titreBrut.replace(/_/g, " ").replace(/\s+/g, " ").trim();

  const numero = extractNumero(file) || extractNumero(titre);
  const dateIso = extractDate(file, numero);
  const type = guessType(file);
  const matiere = guessMatiere(file);

  return {
    type,
    numero,
    titre,
    resume: texte ? texte.slice(0, 500) : titre,
    texte: texte || null,
    juridiction: "Sénégal — Ministère de la Justice",
    matiere,
    source: "justice",
    externalId: pdfUrl,
    sourceUrl: pdfUrl,
    statut: "inconnu",
    langue: "fr",
    dateAdoption: dateIso,
    datePublication: dateIso,
    tags: ["justice", file.replace(/\.pdf$/i, "").slice(0, 60)],
    metadata: {
      wpMediaId: media.id,
      fichier: file,
      slug: media.slug,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  console.log("Ministère de la Justice — énumération de la médiathèque…");
  const media = await listMedia();
  console.log(`${media.length} pièce(s) jointe(s) au total.`);

  const pdfs = media.filter((i) => {
    const u = i.source_url || "";
    if (!/\.pdf(\?|$)/i.test(u)) return false;
    const label = normLabel(
      `${u} ${stripHtml(i.title?.rendered)} ${stripHtml(i.caption?.rendered)}`
    );
    if (NON_LEGAL_RE.test(label)) return false;
    return LEGAL_RE.test(label);
  });
  console.log(`${pdfs.length} PDF juridique(s) candidat(s).`);

  const todo = pdfs.slice(0, LIMIT);
  console.log(`${todo.length} PDF à traiter.\n`);

  // Déduplique par numéro normalisé : « Loi-2017-11.pdf » et
  // « Loi-2017-11-portant-…pdf » → on garde le titre le plus long.
  const byNumero = new Map<string, WpMedia>();
  for (const m of todo) {
    const file = decodeURIComponent((m.source_url || "").split("/").pop() || "");
    const num = extractNumero(file) || extractNumero(stripHtml(m.title?.rendered));
    const key = num || (m.source_url as string);
    const prev = byNumero.get(key);
    const prevLen = prev
      ? (stripHtml(prev.title?.rendered) || "").length + (prev.source_url || "").length
      : 0;
    const curLen = (stripHtml(m.title?.rendered) || "").length + (m.source_url || "").length;
    if (!prev || curLen > prevLen) byNumero.set(key, m);
  }
  const unique = [...byNumero.values()];
  if (unique.length !== todo.length)
    console.log(`${todo.length - unique.length} doublon(s) par numéro ignoré(s).`);

  let i = 0;
  for (const m of unique) {
    i++;
    const pdfUrl = m.source_url!;
    const file = decodeURIComponent(pdfUrl.split("/").pop() || "");
    const label = `[${i}/${unique.length}] ${file.slice(0, 80)}`;
    try {
      const doc = await parsePdf(m, file, pdfUrl);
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
      if (i % 10 === 0) console.log(`  … ${label}`);
    } catch (e) {
      writer.stats.errors++;
      console.error(`  ERREUR ${label} : ${(e as Error).message}`);
    }
  }

  await writer.finalize("justice");
  await (await import("../lib/prisma")).publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
