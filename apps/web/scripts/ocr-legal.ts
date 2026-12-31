// ============================================================
// ocr-legal.ts — OCR des PDF du corpus juridique dont le texte
// extrait est absent (scans) ou corrompu (mauvaise table
// d'encodage des polices → caractères faux type « entré& »,
// « arti~le », « m1se »).
//
// Pipeline : PDF → pdfjs-dist (rendu canvas via la version
// nichée de @napi-rs/canvas utilisée par pdfjs) → tesseract.js
// (fra) → mise à jour de legal_documents.texte.
//
// IMPORTANT Node : createCanvas DOIT venir de la copie
// @napi-rs/canvas nichée dans pdfjs-dist/node_modules, sinon les
// classes Path2D/ImageData diffèrent → InvalidArg ou segfault.
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ocr-legal.ts \
//     [--id <uuid>] [--source vie-publique|justice|…] \
//     [--garbled]      # texte présent mais suspect
//     [--limit N] [--max-pages 80] [--delay 300] [--force] [--workers N]
// ============================================================
import path from "path";
import fs from "fs";
import os from "os";
import { createRequire } from "module";
import {
  loadEnv, arg, has, sleep, fetchPolite,
} from "./lib/legal-ingest";
import type { Jar } from "./lib/legal-ingest";
import { publicPrisma } from "../lib/prisma";

loadEnv();

const require = createRequire(__filename);
const pdfjsPath = require.resolve("pdfjs-dist/legacy/build/pdf.mjs");
const reqPdf = createRequire(pdfjsPath);
const { createCanvas } = reqPdf("@napi-rs/canvas");

let pdfjsMod: any = null;
async function getPdfjs() {
  if (!pdfjsMod) pdfjsMod = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsMod;
}
async function getTesseract() {
  return await import("tesseract.js");
}

const PDFJS_BASE = path
  .resolve("node_modules/pdfjs-dist")
  .replace(/\\/g, "/");

const DELAY = parseInt(arg("delay") || "300", 10);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const MAX_PAGES = arg("max-pages") ? parseInt(arg("max-pages")!, 10) : 80;
const WORKERS = Math.max(1, parseInt(arg("workers") || "1", 10) || 1);
const ONLY_ID = arg("id");
const ONLY_SOURCE = arg("source");
const WANT_GARBLED = has("garbled");
const FORCE = has("force");
const DRY_RUN = has("dry-run");

const jar: Jar = { cookies: new Map() };

/* ------------------------------------------------------------------ */
/* Sélection des documents                                              */
/* ------------------------------------------------------------------ */

/// Ratio de caractères « suspectes » dans un extrait : & ~ · § isolés
/// dans des mots sont le signe d'une table d'encodage cassée.
function garbledScore(texte: string): number {
  const sample = texte.slice(0, 4000);
  const suspicious = (sample.match(/[&~·§]/g) || []).length;
  return suspicious / Math.max(1, sample.length / 100);
}

function pdfUrlOf(meta: any, sourceUrl: string | null): string | null {
  const u = meta?.pdfUrl || (sourceUrl && /\.pdf(\?|$)/i.test(sourceUrl) ? sourceUrl : null);
  return u || null;
}

/* ------------------------------------------------------------------ */
/* Rendu PDF → images → OCR                                             */
/* ------------------------------------------------------------------ */

async function ocrPdf(
  pdfBytes: Buffer,
  workers: any[],
  tmpPrefix: string
): Promise<{ text: string; pages: number }> {
  const pdfjs = await getPdfjs();
  const data = new Uint8Array(pdfBytes);
  const doc = await pdfjs.getDocument({
    data,
    cMapUrl: `${PDFJS_BASE}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_BASE}/standard_fonts/`,
    wasmUrl: `${PDFJS_BASE}/wasm/`,
  }).promise;
  const total = Math.min(doc.numPages, MAX_PAGES);
  const parts: string[] = new Array(total);
  let next = 0;
  let done = 0;
  const run = async (worker: any, wi: number) => {
    while (next < total) {
      const idx = next++;
      const pageNo = idx + 1;
      const page = await doc.getPage(pageNo);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = createCanvas(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height)
      );
      await page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
      }).promise;
      const png = canvas.toBuffer("image/png");
      const tmp = path.join(os.tmpdir(), `${tmpPrefix}-w${wi}-p${pageNo}.png`);
      fs.writeFileSync(tmp, png);
      try {
        const ret = await worker.recognize(png);
        parts[idx] = ret.data.text || "";
      } finally {
        fs.unlink(tmp, () => {});
      }
      done++;
      if (done % 10 === 0) console.log(`      … ${done}/${total}`);
    }
  };
  try {
    await Promise.all(workers.map((w, i) => run(w, i)));
  } finally {
    await doc.destroy();
  }
  return { text: parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim(), pages: total };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  const where: any = {};
  if (ONLY_ID) where.id = ONLY_ID;
  if (ONLY_SOURCE) where.source = ONLY_SOURCE;

  const docs = await publicPrisma.legalDocument.findMany({
    where,
    select: {
      id: true, titre: true, source: true, texte: true,
      sourceUrl: true, metadata: true,
    },
    orderBy: { titre: "asc" },
    take: 5000,
  });

  const todo = docs.filter((d) => {
    const pdf = pdfUrlOf(d.metadata as any, d.sourceUrl);
    if (!pdf) return false;
    if (FORCE) return true;
    const len = (d.texte || "").trim().length;
    if (len < 80) return true; // scan sans texte
    if (WANT_GARBLED && garbledScore(d.texte!) > 0.5) return true;
    return false;
  }).slice(0, LIMIT);

  console.log(`${docs.length} doc(s) source filtrée(s) → ${todo.length} à OCR.`);
  if (!todo.length) return;

  const { createWorker } = await getTesseract();
  const workers = await Promise.all(
    Array.from({ length: WORKERS }, () => createWorker("fra"))
  );
  let ok = 0, fail = 0;
  try {
    for (let i = 0; i < todo.length; i++) {
      const d = todo[i];
      const pdf = pdfUrlOf(d.metadata as any, d.sourceUrl)!;
      const label = `[${i + 1}/${todo.length}] ${d.titre.slice(0, 60)}`;
      try {
        await sleep(DELAY);
        const { body } = await fetchPolite(pdf, jar, {
          delay: 0, binary: true, retries: 2,
        });
        const { text, pages } = await ocrPdf(
          Buffer.from(body as ArrayBuffer),
          workers,
          d.id.slice(0, 8)
        );
        if (text.length < 30) {
          console.log(`  ${label} → OCR vide (${pages} p.)`);
          fail++;
          continue;
        }
        if (!DRY_RUN) {
          const meta = (d.metadata as any) || {};
          await publicPrisma.legalDocument.update({
            where: { id: d.id },
            data: {
              texte: text,
              metadata: { ...meta, ocr: true, ocrNeeded: false, ocrPages: pages, ocrAt: new Date().toISOString() },
            },
          });
        }
        ok++;
        console.log(`  ${label} → ${text.length} car. (${pages} p.)`);
      } catch (e) {
        fail++;
        console.error(`  ERREUR ${label} : ${(e as Error).message.slice(0, 120)}`);
      }
    }
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
  console.log(`\nTerminé : ${ok} OCRisé(s), ${fail} échec(s).`);
  await publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
