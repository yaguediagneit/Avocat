// ============================================================
// ingest-manual.ts — ingestions ciblées de PDF « hors catalogue »
// (URLs fournies manuellement) dans le corpus juridique.
//
// Pour chaque entrée : téléchargement poli → pdfToText → upsert
// (source+externalId) ou mise à jour directe (--update-id).
// Les PDF scannés (pas de couche texte) sont enregistrés avec
// texte=null + metadata.ocrNeeded=true : lancer ensuite
//   node node_modules/tsx/dist/cli.mjs scripts/ocr-legal.ts --id <uuid>
//
// Usage :
//   node node_modules/tsx/dist/cli.mjs scripts/ingest-manual.ts [--dry-run]
// ============================================================
import {
  loadEnv, has, fetchPolite, pdfToText, upsertLegalDocument,
} from "./lib/legal-ingest";
import type { Jar, LegalDocInput } from "./lib/legal-ingest";
import { publicPrisma } from "../lib/prisma";

loadEnv();
const DRY_RUN = has("dry-run");
const jar: Jar = { cookies: new Map() };

interface ManualEntry {
  url: string;
  source: string;
  externalId?: string;
  updateId?: string; // met à jour ce document au lieu d'upsert
  titre: string;
  type: string;
  numero?: string;
  resume?: string;
  juridiction: string;
  matiere?: string;
  statut?: string;
  dateAdoption?: string;
  datePublication?: string;
  tags?: string[];
  /// Nettoyage du texte extrait (ex. césures de fin de ligne).
  clean?: (t: string) => string;
}

const stripPageMarkers = (t: string) =>
  t
    .split("\n")
    .filter((l) => !/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/// Le COCC (cners.sn) est en mise en page 2 colonnes : les mots
/// coupés par césure « mot-\nmot » sont recollés.
const dehyphenate = (t: string) =>
  t.replace(/([a-zàâäéèêëîïôöùûüçœ])-(\r?\n)(?=[a-zàâäéèêëîïôöùûüçœ])/gi, "$1$2");

const ENTRIES: ManualEntry[] = [
  {
    url: "https://justice.sec.gouv.sn/wp-content/uploads/2020/11/codepenal.pdf",
    source: "justice",
    updateId: "e4c1d299-b2f3-4b7e-93d6-9bcbef950812",
    titre: "Code Pénal",
    type: "autre",
    numero: "65-60",
    resume:
      "Code pénal du Sénégal (loi n° 65-60 du 21 juillet 1965, modifiée notamment par la loi n° 2016-29). Texte consolidé publié par le Ministère de la Justice.",
    juridiction: "Sénégal — Ministère de la Justice",
    matiere: "penal",
    statut: "modifie",
    dateAdoption: "1965-07-21",
    tags: ["justice", "code", "code-penal"],
  },
  {
    // Le code pénal de la Primature n'avait qu'un extrait (notice) :
    // on le complète avec le texte intégral du PDF Justice (même code).
    url: "https://justice.sec.gouv.sn/wp-content/uploads/2020/11/codepenal.pdf",
    source: "primature",
    updateId: "da897e5c-e1a3-4677-be64-078d87abe921",
    titre: "CODE PÉNAL",
    type: "loi",
    resume:
      "Code pénal du Sénégal (loi n° 65-60 du 21 juillet 1965, modifiée notamment par la loi n° 2016-29). Texte intégral.",
    juridiction: "Sénégal — Primature",
    matiere: "penal",
    statut: "modifie",
    dateAdoption: "1965-07-21",
    tags: ["primature", "code-penal"],
  },
  {
    url: "https://justice.sec.gouv.sn/wp-content/uploads/2021/01/Decret-numero-64-572-du-30-juillet-1964-CPC.pdf",
    source: "justice",
    titre: "Code de procédure civile (Décret n° 64-572 du 30 juillet 1964)",
    type: "decret",
    numero: "64-572",
    resume:
      "Code de procédure civile du Sénégal, décret n° 64-572 du 30 juillet 1964. Scan officiel du Ministère de la Justice.",
    juridiction: "Sénégal — Ministère de la Justice",
    matiere: "civil",
    statut: "en_vigueur",
    dateAdoption: "1964-07-30",
    tags: ["justice", "code", "cpc"],
  },
  {
    url: "https://www.praxis-fwa.com/library-files/code-procedure-civile-senegal.pdf",
    source: "praxis-fwa",
    titre: "Code de procédure civile — texte intégral consolidé",
    type: "autre",
    resume:
      "Code de procédure civile du Sénégal, texte intégral consolidé (955 articles). Copie de la bibliothèque juridique Praxis FWA.",
    juridiction: "Sénégal",
    matiere: "civil",
    statut: "en_vigueur",
    tags: ["code", "cpc", "consolide"],
    clean: stripPageMarkers,
  },
  {
    url: "https://justice.sec.gouv.sn/wp-content/uploads/2020/11/codedutravail.pdf",
    source: "justice",
    updateId: "dbf2e6fc-70f7-487d-89b1-bb0cd9a60cea",
    titre: "Code du travail",
    type: "autre",
    resume:
      "Code du travail du Sénégal. Texte publié par le Ministère de la Justice.",
    juridiction: "Sénégal — Ministère de la Justice",
    matiere: "social",
    statut: "modifie",
    tags: ["justice", "code", "travail"],
  },
  {
    url: "https://www.cners.sn/public/docs/1587484150.pdf",
    source: "cners",
    titre: "Code des obligations civiles et commerciales (COCC)",
    type: "autre",
    resume:
      "Nouveau Code des obligations civiles et commerciales (COCC), Acte uniforme OHADA révisé. Publié par la CNERS.",
    juridiction: "OHADA — Application au Sénégal",
    matiere: "civil",
    statut: "en_vigueur",
    tags: ["code", "cocc", "ohada", "obligations"],
    clean: (t) => dehyphenate(stripPageMarkers(t)),
  },
  {
    // Scan sans couche texte : on remplace le texte corrompu du
    // document vie-publique existant (vp-6425) et on le ré-OCRise
    // depuis ce PDF via scripts/ocr-legal.ts --id <uuid>.
    url: "https://www.vie-publique.sn/docs/ce23ee17-0972-4f38-bbe9-a5391b4a7b84/code-construction-senegal.pdf",
    source: "vie-publique",
    updateId: "f2b242be-8382-44c2-8306-0f8e040a267e",
    titre: "Loi n°2009-23 portant Code de la Construction",
    type: "loi",
    numero: "2009-23",
    resume:
      "Code de la construction du Sénégal (loi n° 2009-23). Scan officialisé — texte OCRisé.",
    juridiction: "Sénégal — Vie-Publique.sn",
    matiere: "administratif",
    statut: "en_vigueur",
    tags: ["vie-publique", "code", "construction"],
  },
];

async function main() {
  for (const e of ENTRIES) {
    console.log(`\n=== ${e.titre} (${e.url})`);
    const { body } = await fetchPolite(e.url, jar, { binary: true, delay: 400 });
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body as ArrayBuffer);
    let texte = await pdfToText(buf);
    // On retire les marqueurs de page « -- N of M -- » puis on
    // applique le nettoyage spécifique : un scan sans couche texte
    // ne doit jamais être stocké comme « texte ».
    if (e.clean) texte = e.clean(texte);
    texte = stripPageMarkers(texte);
    console.log(`    PDF ${(buf.length / 1024).toFixed(0)} Ko → texte ${texte.length} car.`);

    const meta = {
      pdfUrl: e.url,
      ocrNeeded: texte.length < 500,
      ...(e.updateId ? { majManuelle: new Date().toISOString().slice(0, 10) } : {}),
    };

    if (DRY_RUN) {
      console.log(`    dry-run : ${texte.slice(0, 80).replace(/\n/g, " ")}…`);
      continue;
    }

    if (e.updateId) {
      // Préserve les métadonnées existantes (pdfUrl d'origine…).
      const existing = await publicPrisma.legalDocument.findUnique({
        where: { id: e.updateId },
        select: { metadata: true },
      });
      const prevMeta =
        existing?.metadata && typeof existing.metadata === "object"
          ? (existing.metadata as Record<string, unknown>)
          : {};
      await publicPrisma.legalDocument.update({
        where: { id: e.updateId },
        data: {
          titre: e.titre,
          type: e.type,
          numero: e.numero ?? null,
          resume: e.resume ?? null,
          texte: texte.length >= 500 ? texte : null,
          juridiction: e.juridiction,
          matiere: e.matiere ?? null,
          statut: e.statut ?? "inconnu",
          dateAdoption: e.dateAdoption ? new Date(`${e.dateAdoption}T00:00:00Z`) : undefined,
          sourceUrl: e.url,
          tags: e.tags ?? [],
          metadata: {
            ...prevMeta,
            ...meta,
            pdfUrlOrigine: prevMeta.pdfUrl ?? null,
            pdfUrl: e.url,
          },
        },
      });
      console.log(`    mis à jour : ${e.updateId}`);
    } else {
      await upsertLegalDocument({
        type: e.type,
        numero: e.numero,
        titre: e.titre,
        resume: e.resume,
        texte: texte.length >= 500 ? texte : null,
        juridiction: e.juridiction,
        matiere: e.matiere,
        source: e.source,
        externalId: e.externalId ?? e.url,
        sourceUrl: e.url,
        statut: e.statut,
        dateAdoption: e.dateAdoption,
        datePublication: e.datePublication,
        tags: e.tags,
        metadata: meta,
      } as LegalDocInput);
      console.log(`    upserté : ${e.source} / ${e.externalId ?? e.url}`);
    }
  }
  await publicPrisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
