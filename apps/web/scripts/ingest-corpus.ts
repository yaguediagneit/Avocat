// ============================================================
// ingest-corpus.ts — lanceur unifié des connecteurs du corpus
// juridique (scripts/ingest-*.ts), pour la veille périodique.
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-corpus.ts \
//     [--sources juricaf,conseil-constitutionnel,coursupreme,primature,lawsafrica] \
//     [--pays "Sénégal,OHADA"] [--juridictions "Cour suprême"] \
//     [--since 2025-01-01] [--limit 100] [--delay 700] \
//     [--dry-run] [--out-prefix data/veille]
//
// Ordre par défaut : sources rapides (catalogues) puis
// jurisprudence. Chaque connecteur est exécuté dans un
// sous-processus ; un échec n'arrête pas les suivants.
// ============================================================
import { spawnSync } from "child_process";
import path from "path";

const TSX = path.join("node_modules", "tsx", "dist", "cli.mjs");

const SOURCES_DEFAULT = [
  "primature",
  "justice",
  "viepublique",
  "conseil-constitutionnel",
  "coursupreme",
  "juricaf",
  "lawsafrica",
];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const has = (name: string) => process.argv.includes(`--${name}`);

const sources = (arg("sources") || SOURCES_DEFAULT.join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const passthrough = ["pays", "juridictions", "since", "limit", "delay", "all-senegal", "dry-run", "place", "places", "urls-file", "types", "no-pdf"];
const extraArgs: string[] = [];
for (const p of passthrough) {
  const v = arg(p);
  if (v !== undefined) extraArgs.push(`--${p}`, v);
  else if (has(p)) extraArgs.push(`--${p}`);
}
const outPrefix = arg("out-prefix");
if (outPrefix) extraArgs.push("--out", `${outPrefix}-${new Date().toISOString().slice(0, 10)}.json`);

const SCRIPTS: Record<string, string> = {
  primature: "ingest-primature.ts",
  justice: "ingest-justice.ts",
  viepublique: "ingest-viepublique.ts",
  "conseil-constitutionnel": "ingest-conseil-constitutionnel.ts",
  coursupreme: "ingest-coursupreme.ts",
  juricaf: "ingest-juricaf.ts",
  lawsafrica: "ingest-lawsafrica.ts",
};

const results: { source: string; code: number | null }[] = [];

for (const source of sources) {
  const script = SCRIPTS[source];
  if (!script) {
    console.error(`Source inconnue : ${source} (connues : ${Object.keys(SCRIPTS).join(", ")})`);
    continue;
  }
  console.log(`\n${"=".repeat(60)}\n▶ ${source} — ${script}\n${"=".repeat(60)}`);
  const args = [TSX, path.join("scripts", script), ...extraArgs];
  const r = spawnSync(process.execPath, args, {
    stdio: "inherit",
    env: process.env,
  });
  results.push({ source, code: r.status });
}

console.log(`\n${"=".repeat(60)}\nSynthèse :`);
for (const r of results) {
  console.log(`  ${r.code === 0 ? "OK " : "ÉCHEC"} ${r.source} (code ${r.code ?? "?"})`);
}
const failed = results.filter((r) => r.code !== 0);
process.exit(failed.length ? 1 : 0);
