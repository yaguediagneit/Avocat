// ============================================================
// ingest-coursupreme.ts — ingestion des publications de la
// Cour suprême du Sénégal (coursupreme.sn).
//
// Le site ne publie pas les décisions individuellement : sa
// rubrique Jurisprudence renvoie vers JURICAF. En revanche il
// héberge des PDF :
//   - bulletins des arrêts (recueils de décisions par chambre)
//   - bulletins d'information, rapports annuels, actes de
//     colloques (section /publications/).
//
// Ce connecteur parcourt /publications/ et /sde/, collecte les
// liens PDF et les enregistre comme documents du corpus
// (bulletins → jurisprudence ; rapports/études → autre).
// Le texte est extrait du PDF quand il est numérique.
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-coursupreme.ts \
//     [--pages "/publications/,/sde/"] [--delay 800] [--dry-run] [--out fichier.json]
// ============================================================
import {
  loadEnv, arg, has, sleep, fetchPolite, pdfToText,
  upsertLegalDocument, IngestWriter, LegalDocInput,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";

loadEnv();

const BASE = "https://coursupreme.sn";
const DELAY = parseInt(arg("delay") || "800", 10);
const DRY_RUN = has("dry-run");
const OUT = arg("out");
const PAGES = (arg("pages") || "/publications/,/sde/,/audiences/").split(",").map((s) => s.trim());

const writer = new IngestWriter(DRY_RUN, OUT);
const jar: Jar = { cookies: new Map() };

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;|&#8217;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

/// Déduit le type de document depuis l'URL et le titre de la page.
function guessType(urlPath: string, titre: string): { type: string; matiere: string | null } {
  const s = `${urlPath} ${titre}`.toLowerCase();
  if (/bulletin.*arr.t|arr.t.*bulletin/.test(s)) return { type: "jurisprudence", matiere: null };
  if (/rapport|bilan|activit|allocution|discours|s.ance|colloque|ouvrage|jumelage/.test(s))
    return { type: "autre", matiere: null };
  if (/arr.t|minist.riel/.test(s)) return { type: "arrete", matiere: null };
  if (/d.cr.t/.test(s)) return { type: "decret", matiere: null };
  if (/r.glement|statut|ordonnance/.test(s)) return { type: "reglement", matiere: null };
  if (/\bloi\b|organique/.test(s)) return { type: "loi", matiere: null };
  return { type: "autre", matiere: null };
}

/// Extrait un titre lisible depuis le nom de fichier PDF.
function titreFromFilename(file: string): string {
  return decodeEntities(
    file
      .replace(/\.pdf$/i, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

async function collectPdfLinks(): Promise<{ url: string; pageTitle: string }[]> {
  const links = new Map<string, string>();
  for (const page of PAGES) {
    const url = page.startsWith("http") ? page : `${BASE}${page}`;
    try {
      const { body, res } = await fetchPolite(url, jar, { delay: DELAY, retries: 2 });
      if (!res.ok) {
        console.error(`  ${page} → HTTP ${res.status}`);
        continue;
      }
      const html = body as string;
      const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1];
      const pageTitle = h1 ? decodeEntities(h1.replace(/<[^>]+>/g, "")).trim() : page;
      const re = /href="([^"]+\.pdf[^"]*)"/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(html))) {
        let href = m[1].replace(/&amp;/g, "&");
        if (href.startsWith("/")) href = `${BASE}${href}`;
        else if (!href.startsWith("http")) href = `${url.replace(/\/$/, "")}/${href}`;
        if (!links.has(href)) links.set(href, pageTitle);
      }
      console.log(`  ${page} : ${links.size} PDF collecté(s)`);
    } catch (e) {
      console.error(`  ${page} : ${(e as Error).message}`);
    }
  }
  return [...links.entries()].map(([url, pageTitle]) => ({ url, pageTitle }));
}

async function main() {
  console.log("Cour suprême — collecte des publications PDF…");
  const pdfs = await collectPdfLinks();
  console.log(`${pdfs.length} PDF à traiter.`);

  for (let i = 0; i < pdfs.length; i++) {
    const { url, pageTitle } = pdfs[i];
    const file = url.split("/").pop() || url;
    const label = `[${i + 1}/${pdfs.length}] ${file}`;
    try {
      await sleep(DELAY);
      const { body, res } = await fetchPolite(url, jar, { delay: 0, binary: true, retries: 2 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const texte = await pdfToText(body as ArrayBuffer);

      const { type, matiere } = guessType(url, `${pageTitle} ${file}`);
      const doc: LegalDocInput = {
        type,
        numero: null,
        titre: titreFromFilename(file),
        resume: `${pageTitle} — publication de la Cour suprême du Sénégal`,
        texte: texte || null,
        juridiction: "Cour suprême",
        matiere,
        source: "cour-supreme",
        externalId: url,
        sourceUrl: url,
        statut: "en_vigueur",
        langue: "fr",
        tags: ["cour-supreme", type],
        metadata: {
          pageSource: pageTitle,
          pdfTexteExtrait: texte.length > 100,
        },
      };

      if (DRY_RUN) {
        writer.docs.push(doc);
        writer.stats.created++;
      } else {
        await upsertLegalDocument(doc);
        writer.stats.created++;
      }
      console.log(`  OK ${label} (${texte.length} car. texte)`);
    } catch (e) {
      writer.stats.errors++;
      console.error(`  ERREUR ${label} : ${(e as Error).message}`);
    }
  }

  await writer.finalize("cour-supreme");
  await (await import("../lib/prisma")).publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
