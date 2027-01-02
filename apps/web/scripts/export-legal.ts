// ============================================================
// export-legal.ts — exporte le corpus juridique local vers
// data/legal-export/import-XX.json, prêt à être rejoué via
// POST /api/superadmin/legal/documents/import (session superadmin).
//
//   - Documents actifs uniquement.
//   - texte > 500 000 car. → import-big.json (nécessite le code
//     déployé avec la limite relevée à 2 Mo, commit 0ed9108).
//   - Les autres sont découpés en chunks de 500 (limite du schéma
//     d'import) : import-01.json, import-02.json, …
//
// Usage : node node_modules/tsx/dist/cli.mjs scripts/export-legal.ts
// ============================================================
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadEnv } from "./lib/legal-ingest";
import { publicPrisma } from "../lib/prisma";

loadEnv();

const OUT_DIR = path.resolve("data/legal-export");
const BIG_THRESHOLD = 500_000;
const CHUNK = 500;

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

async function main() {
  const docs = await publicPrisma.legalDocument.findMany({
    where: { actif: true },
    orderBy: { createdAt: "asc" },
    select: {
      type: true,
      numero: true,
      titre: true,
      resume: true,
      texte: true,
      juridiction: true,
      matiere: true,
      source: true,
      externalId: true,
      sourceUrl: true,
      statut: true,
      langue: true,
      dateAdoption: true,
      datePublication: true,
      tags: true,
      metadata: true,
    },
  });

  const small: unknown[] = [];
  const big: unknown[] = [];
  for (const d of docs) {
    const doc = {
      type: d.type,
      numero: d.numero,
      titre: d.titre,
      resume: d.resume,
      texte: d.texte,
      juridiction: d.juridiction,
      matiere: d.matiere,
      source: d.source,
      externalId: d.externalId,
      sourceUrl: d.sourceUrl,
      statut: d.statut,
      langue: d.langue,
      dateAdoption: ymd(d.dateAdoption),
      datePublication: ymd(d.datePublication),
      tags: Array.isArray(d.tags)
        ? (d.tags as unknown[]).map((t) => String(t).trim().slice(0, 80)).filter(Boolean).slice(0, 50)
        : [],
      metadata: d.metadata ?? undefined,
      relations: [],
    };
    ((d.texte?.length ?? 0) > BIG_THRESHOLD ? big : small).push(doc);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  // Nettoie les anciens chunks pour éviter les fichiers obsolètes.
  for (const f of ["import-big.json"]) {
    writeFileSync(path.join(OUT_DIR, f), JSON.stringify({ documents: big }, null, 1));
  }
  const chunks = Math.ceil(small.length / CHUNK);
  for (let i = 0; i < chunks; i++) {
    const part = small.slice(i * CHUNK, (i + 1) * CHUNK);
    writeFileSync(
      path.join(OUT_DIR, `import-${String(i + 1).padStart(2, "0")}.json`),
      JSON.stringify({ documents: part })
    );
  }
  // Supprime les chunks d'un export précédent plus long.
  const { readdirSync, unlinkSync } = await import("node:fs");
  for (const f of readdirSync(OUT_DIR)) {
    const m = /^import-(\d+)\.json$/.exec(f);
    if (m && parseInt(m[1], 10) > chunks) unlinkSync(path.join(OUT_DIR, f));
  }

  console.log(
    `${docs.length} docs actifs → ${small.length} petits (${chunks} chunk(s) de ${CHUNK}) + ${big.length} gros (> ${BIG_THRESHOLD} car.)`
  );
  await publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
