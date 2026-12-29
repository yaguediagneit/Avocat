// ============================================================
// ingest-conseil-constitutionnel.ts — ingestion des décisions
// du Conseil constitutionnel du Sénégal.
//
// Source : API REST WordPress du site officiel
//   https://conseilconstitutionnel.sn/wp-json/wp/v2/docs
// (type de contenu « docs », ~156 décisions). Chaque entrée
// embarque un lecteur PDF (EmbedPress) : on récupère l'URL du
// PDF dans content.rendered, on télécharge et on extrait le
// texte avec pdf-parse.
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-conseil-constitutionnel.ts \
//     [--limit 50] [--since 2020] [--delay 500] [--dry-run] [--out fichier.json]
// ============================================================
import {
  loadEnv, arg, has, sleep, fetchPolite, pdfToText,
  upsertLegalDocument, IngestWriter,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";

loadEnv();

const BASE = "https://conseilconstitutionnel.sn";
const API = `${BASE}/wp-json/wp/v2/docs`;
const DELAY = parseInt(arg("delay") || "500", 10);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const SINCE_YEAR = arg("since") ? parseInt(arg("since")!, 10) : 0;
const DRY_RUN = has("dry-run");
const OUT = arg("out");

const writer = new IngestWriter(DRY_RUN, OUT);
const jar: Jar = { cookies: new Map() };

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#8217;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

/// « Décision n° 1/C/2024 », « DÉCISION N° 1-C-1999 » → « 1/C/2024 »
function normalizeNumero(raw: string, urlYear?: string): string | null {
  const s = decodeEntities(raw)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Cherche un motif type 12/C/2024, 1-C-1999, 9/E/2024, 3/C/93…
  let m = s.match(/(\d{1,3})\s*[/-]\s*([A-Z]{1,3})\s*[/-]\s*(\d{2,4})/i);
  if (m) {
    let year = m[3];
    if (year.length === 2) year = `20${year}`;
    return `${m[1]}/${m[2].toUpperCase()}/${year}`;
  }
  // Motif sans lettre : « Décision n° 10/2026 »
  m = s.match(/(\d{1,3})\s*[/-]\s*(\d{4})/);
  if (m) return `${m[1]}/${m[2]}`;
  return null;
}

/// Extrait l'URL PDF depuis le HTML du lecteur EmbedPress
/// (paramètre file= URL-encodé) ou un lien .pdf direct.
function extractPdfUrl(contentHtml: string): string | null {
  const fileMatch = contentHtml.match(/file=([^&"'\s]+)/);
  if (fileMatch) {
    try {
      // Le paramètre file= peut être suivi de #key=… (fragment du viewer)
      const u = decodeURIComponent(fileMatch[1]).split("#")[0].split("?")[0];
      if (/\.pdf$/i.test(u)) return u;
    } catch {
      /* ignore */
    }
  }
  const direct = contentHtml.match(/https?:\/\/[^"'\s]+\.pdf(?:\?[^"'\s]*)?/i);
  if (direct) return direct[0].replace(/&amp;/g, "&");
  return null;
}

/// « Décision n° 20/E/2024 » → type decision ; « Avis … » → decision aussi.
function guessType(titre: string, slug: string): string {
  const s = `${titre} ${slug}`.toLowerCase();
  if (/avis|consultation/.test(s)) return "decision";
  return "decision";
}

/* ------------------------------------------------------------------ */
/* API WP                                                               */
/* ------------------------------------------------------------------ */

interface WpDoc {
  id: number;
  date: string;
  link: string;
  slug: string;
  title: { rendered: string };
  content: { rendered: string };
  doc_category_info?: { term_name?: string; term_url?: string }[];
}

async function listDocs(): Promise<WpDoc[]> {
  const docs: WpDoc[] = [];
  for (let page = 1; page <= 50; page++) {
    const res = await fetch(`${API}?per_page=100&page=${page}&_fields=id,date,link,slug,title,content,doc_category_info`, {
      headers: { "User-Agent": "CabinetLegalBot/1.0", Accept: "application/json" },
    });
    if (res.status === 400) break; // fin de pagination WP
    if (!res.ok) throw new Error(`WP docs page ${page} → ${res.status}`);
    const batch = (await res.json()) as WpDoc[];
    if (!batch.length) break;
    docs.push(...batch);
    console.log(`  page ${page} : ${batch.length} doc(s) (${docs.length} total)`);
    if (docs.length >= LIMIT) break;
    await sleep(300);
  }
  return docs.slice(0, LIMIT);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  console.log("Conseil constitutionnel — récupération de la liste…");
  const docs = await listDocs();
  const filtered = SINCE_YEAR
    ? docs.filter((d) => parseInt(d.date.slice(0, 4), 10) >= SINCE_YEAR)
    : docs;
  console.log(`${filtered.length} décision(s) à traiter.`);

  for (let i = 0; i < filtered.length; i++) {
    const d = filtered[i];
    const label = `[${i + 1}/${filtered.length}] ${d.title.rendered}`;
    try {
      const titre = decodeEntities(d.title.rendered).replace(/\s+/g, " ").trim();
      // Année depuis l'URL (/decisions/2024/…) ou la catégorie « 2024 ».
      const urlYear = d.link.match(/decisions\/(\d{4})\//)?.[1];
      const catYear = d.doc_category_info?.[0]?.term_name?.match(/\d{4}/)?.[0];
      const year = urlYear || catYear || d.date.slice(0, 4);
      const numero = normalizeNumero(titre, year) || normalizeNumero(d.slug.replace(/-/g, " "));

      // PDF
      const pdfUrl = extractPdfUrl(d.content?.rendered || "");
      let texte = "";
      if (pdfUrl) {
        await sleep(DELAY);
        const { body } = await fetchPolite(pdfUrl, jar, { delay: 0, binary: true, retries: 2 });
        texte = await pdfToText(body as ArrayBuffer);
      }

      const doc: import("./lib/legal-ingest").LegalDocInput = {
        type: guessType(titre, d.slug),
        numero,
        titre,
        resume: titre,
        texte: texte || null,
        juridiction: "Conseil constitutionnel",
        matiere: "constitutionnel",
        source: "conseil-constitutionnel",
        externalId: d.link.replace(/\/$/, ""),
        sourceUrl: d.link,
        statut: "en_vigueur",
        langue: "fr",
        // La date WP est la date d'import, pas de décision : on ne
        // conserve que l'année (metadata.année + tag).
        dateAdoption: null,
        datePublication: null,
        tags: ["conseil-constitutionnel", ...(year ? [year] : [])],
        metadata: {
          wpId: d.id,
          slug: d.slug,
          pdfUrl,
          année: year,
          pdfTexteExtrait: texte.length > 100,
        },
      };

      if (!doc.titre) {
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
      if (writer.stats.created % 10 === 0)
        console.log(`  … ${writer.stats.created} décision(s) (${label.slice(0, 50)})`);
    } catch (e) {
      writer.stats.errors++;
      console.error(`  ERREUR ${label} : ${(e as Error).message}`);
    }
  }

  await writer.finalize("conseil-constitutionnel");
  await (await import("../lib/prisma")).publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
