// ============================================================
// ingest-lawsafrica.ts — ingestion du corpus juridique depuis
// l'API officielle Laws.Africa Content API v3 (celle qui
// alimente SenLII, AfricanLII…).
//
// Prérequis :
//   - LAWSAFRICA_API_KEY dans .env ou l'environnement
//     (clé gratuite : https://platform.laws.africa/api-keys/)
//   - DATABASE_URL (accès au schéma public)
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-lawsafrica.ts \
//     [--place sn] [--places sn,aa-ohada] [--limit 50] \
//     [--since 2024-01-01] [--dry-run] [--out fichier.json] \
//     [--delay 400]
//
//   --place / --places : codes FRBR des collections
//     (sn = Sénégal, aa-ohada = OHADA, aa-au, aa-ecowas…).
//   --limit    : nombre max de documents à traiter (défaut : tous).
//   --since    : ne traiter que les expressions mises à jour depuis
//     cette date (updated_at__gte) — ingestion incrémentale.
//   --dry-run  : n'écrit rien en base, produit le JSON d'import
//     (format /api/superadmin/legal/documents/import) dans --out
//     (défaut data/legal-import-<date>.json).
//   --delay    : pause en ms entre deux requêtes de contenu
//     (politesse, défaut 400).
// ============================================================
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import path from "path";
import { publicPrisma } from "../lib/prisma";

const envPath = path.join(process.cwd(), ".env");
function loadEnv() {
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    if (k && process.env[k] === undefined) process.env[k] = t.slice(i + 1).trim();
  }
}
loadEnv();

const API = "https://api.laws.africa/v3";
const API_KEY = process.env.LAWSAFRICA_API_KEY || "";

/* ------------------------------------------------------------------ */
/* Arguments                                                           */
/* ------------------------------------------------------------------ */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const has = (name: string) => process.argv.includes(`--${name}`);

const PLACES = (arg("places") || arg("place") || "sn").split(",").map((s) => s.trim()).filter(Boolean);
const LIMIT = arg("limit") ? parseInt(arg("limit")!, 10) : Infinity;
const SINCE = arg("since") || "";
const DRY_RUN = has("dry-run");
const DELAY = parseInt(arg("delay") || "400", 10);
const OUT = arg("out") || path.join("data", `legal-import-${new Date().toISOString().slice(0, 10)}.json`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* API Laws.Africa                                                     */
/* ------------------------------------------------------------------ */

async function api(pathname: string, accept = "application/json"): Promise<Response> {
  const res = await fetch(`${API}${pathname}`, {
    headers: { Authorization: `Bearer ${API_KEY}`, Accept: accept },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Laws.Africa ${pathname} → ${res.status} ${body.slice(0, 200)}`);
  }
  return res;
}

/// Ramène un FRBR URI (complet ou chemin) au chemin attendu par l'API :
/// "/akn/sn/act/2001/03/fra" ou "akn/sn/act/2001/03/fra@2001-01-22".
function frbrPath(frbrUri: string): string {
  let p = frbrUri.trim();
  try {
    const u = new URL(p);
    p = u.pathname;
  } catch {
    /* déjà un chemin */
  }
  if (!p.startsWith("/")) p = `/${p}`;
  // L'API attend le FRBR sans le préfixe /v3 ni langue ? Non : le chemin
  // inclut la langue (fra/eng) — on conserve tel quel.
  return p;
}

async function listWorkExpressions(place: string) {
  const items: any[] = [];
  let page = 1;
  for (;;) {
    const qs = new URLSearchParams({ page: String(page), page_size: "100" });
    if (SINCE) qs.set("updated_at__gte", SINCE);
    const res = await api(`/places/${place}/work-expressions?${qs}`);
    const data = await res.json();
    items.push(...(data.results || []));
    console.log(`  ${place} page ${page} : ${data.results?.length ?? 0} expression(s) (${items.length}/${data.count ?? "?"})`);
    if (!data.next || items.length >= LIMIT) break;
    page++;
    await sleep(300);
  }
  return items.slice(0, LIMIT);
}

/* ------------------------------------------------------------------ */
/* Contenu                                                             */
/* ------------------------------------------------------------------ */

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

/// HTML (Akoma Ntoso rendu) → texte brut lisible : les balises de
/// structure deviennent des sauts de ligne, le reste est supprimé.
function htmlToText(html: string): string {
  let t = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|table|blockquote)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  t = decodeEntities(t);
  // Nettoyage : lignes vides multiples, espaces
  t = t
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== ""))
    .join("\n");
  return t.trim();
}

async function fetchContent(expressionFrbrUri: string): Promise<string> {
  const base = frbrPath(expressionFrbrUri).replace(/\/$/, "");
  for (const fmt of ["html", "xml"]) {
    try {
      const res = await api(`${base}.${fmt}`, fmt === "html" ? "text/html" : "application/xml");
      const text = await res.text();
      const out = htmlToText(text);
      if (out.length > 100) return out;
    } catch (e) {
      console.warn(`    contenu ${fmt} indisponible : ${(e as Error).message}`);
    }
  }
  return "";
}

/* ------------------------------------------------------------------ */
/* Mapping vers LegalDocument                                          */
/* ------------------------------------------------------------------ */

const JURIDICTIONS: Record<string, string> = {
  sn: "Sénégal",
  "aa-ohada": "OHADA",
  "aa-au": "Union africaine",
  "aa-ecowas": "CEDEAO",
};

/// Déduit le type de document depuis le FRBR URI et le titre.
/// FRBR : /akn/{place}/{nature}/{subtype?}/{year}/{number}/{lang}
function mapType(frbrUri: string, title: string): string {
  const seg = frbrUri.split("/").filter(Boolean);
  const nature = seg[2] || "";
  const subtype = seg[3] || "";
  if (/constitution/i.test(title) && /^Loi portant/i.test(title)) return "constitution";
  if (nature === "judgment" || /jurisprudence|arr[eê]t/i.test(nature)) return "jurisprudence";
  if (subtype === "decree" || nature === "decree") return "decret";
  if (["mo", "order", "arrete"].includes(subtype)) return "arrete";
  if (nature === "act") return "loi";
  if (["regulation", "reglement"].includes(nature)) return "reglement";
  return "autre";
}

function mapNumero(year: string, number: string): string {
  if (!number) return "";
  if (number.includes("-")) return number;
  return `${year}-${number.padStart(2, "0")}`;
}

function mapStatut(w: any): string {
  if (w.repeal) return "abroge";
  if (w.commenced) return "en_vigueur";
  return "inconnu";
}

function toDate(v?: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

async function main() {
  if (!API_KEY) {
    console.error("LAWSAFRICA_API_KEY manquant (.env ou environnement).");
    console.error("Clé gratuite : https://platform.laws.africa/api-keys/");
    process.exit(1);
  }

  console.log(`Lieux : ${PLACES.join(", ")}`);
  const expressions: any[] = [];
  for (const place of PLACES) {
    expressions.push(...(await listWorkExpressions(place)));
  }
  console.log(`${expressions.length} expression(s) à traiter.`);

  const importDocs: any[] = [];
  const stats = { created: 0, updated: 0, skipped: 0, errors: 0 };

  for (let i = 0; i < expressions.length; i++) {
    const w = expressions[i];
    const label = `${w.title || w.work_title || w.expression_frbr_uri} [${i + 1}/${expressions.length}]`;
    try {
      // Ne garder que la version française quand elle existe.
      const exprUri: string = w.expression_frbr_uri || "";
      if (!exprUri) {
        stats.skipped++;
        continue;
      }

      let texte = "";
      if (!w.stub) {
        await sleep(DELAY);
        texte = await fetchContent(exprUri);
      }

      const doc = {
        type: mapType(w.frbr_uri || exprUri, w.work_title || w.title || ""),
        numero: mapNumero(w.year || "", w.number || "") || null,
        titre: (w.work_title || w.title || "").trim(),
        resume: (w.work_title || w.title || "").trim(),
        texte: texte || null,
        juridiction: JURIDICTIONS[w.country || ""] || w.country || null,
        matiere: null,
        source: "senlii",
        externalId: exprUri,
        sourceUrl: `https://senlii.org/fr${frbrPath(exprUri)}`,
        statut: mapStatut(w),
        langue: (w.language || "fra").startsWith("fra")
          ? "fr"
          : (w.language || "").startsWith("eng")
            ? "en"
            : "autre",
        dateAdoption: toDate(w.assent_date)?.toISOString().slice(0, 10) || null,
        datePublication: toDate(w.publication_date)?.toISOString().slice(0, 10) || null,
        tags: [
          ...(w.type_name ? [w.type_name] : []),
          ...(w.taxonomy_topics || []),
          w.numbered_title ? String(w.numbered_title) : "",
        ].filter(Boolean),
        metadata: {
          frbrUri: w.frbr_uri || null,
          publicationName: w.publication_name || null,
          publicationNumber: w.publication_number || null,
          commencementDate: w.commencement_date || null,
          repealed: !!w.repeal,
          repealedDate: w.repeal?.date || null,
          amendments: (w.work_amendments || w.amendments || []).map((a: any) => ({
            date: a.date || null,
            amendingTitle: a.amending_title || null,
            amendingUri: a.amending_uri || null,
          })),
        },
        relations: [],
      };

      if (!doc.titre) {
        stats.skipped++;
        continue;
      }
      importDocs.push(doc);

      if (!DRY_RUN) {
        // Upsert par (source, externalId).
        const existing = await publicPrisma.legalDocument.findUnique({
          where: { source_externalId: { source: "senlii", externalId: exprUri } },
          select: { id: true },
        });
        const { relations: _r, ...data } = doc as any;
        let docId: string;
        if (existing) {
          await publicPrisma.legalDocument.update({ where: { id: existing.id }, data });
          docId = existing.id;
          stats.updated++;
        } else {
          const created = await publicPrisma.legalDocument.create({ data });
          docId = created.id;
          stats.created++;
        }

        // Relations « modifie » : chaque amendement référence le texte
        // modificatif (amending_uri = FRBR du travail amendant, stocké
        // dans metadata.frbrUri des documents ingérés).
        for (const a of doc.metadata.amendments as any[]) {
          if (!a.amendingUri) continue;
          try {
            const amending = await publicPrisma.legalDocument.findFirst({
              where: {
                source: "senlii",
                metadata: { path: ["frbrUri"], equals: a.amendingUri },
              },
              select: { id: true },
            });
            if (amending && amending.id !== docId) {
              await publicPrisma.legalDocumentRelation.upsert({
                where: {
                  documentId_relatedId_type: {
                    documentId: amending.id,
                    relatedId: docId,
                    type: "modifie",
                  },
                },
                update: {},
                create: {
                  documentId: amending.id,
                  relatedId: docId,
                  type: "modifie",
                  note: a.date ? `en vigueur le ${a.date}` : null,
                },
              });
            }
          } catch {
            /* relation ignorée : texte modificatif absent du corpus */
          }
        }
      }
      if ((i + 1) % 25 === 0) console.log(`  … ${i + 1}/${expressions.length} (${label.slice(0, 60)})`);
    } catch (e) {
      stats.errors++;
      console.error(`  ERREUR ${label} : ${(e as Error).message}`);
    }
  }

  if (DRY_RUN) {
    mkdirSync(path.dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify({ documents: importDocs }, null, 2), "utf8");
    console.log(`\nDry-run : ${importDocs.length} document(s) écrit(s) dans ${OUT}`);
  } else {
    console.log(`\nTerminé : ${stats.created} créé(s), ${stats.updated} mis à jour, ${stats.skipped} ignoré(s), ${stats.errors} erreur(s).`);
  }

  await publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
