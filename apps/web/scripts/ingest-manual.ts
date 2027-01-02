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
  loadEnv, arg, has, fetchPolite, pdfToText, upsertLegalDocument,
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
  /// Force le statut « scan » même si pdfToText remonte quelques
  /// caractères (ex. en-têtes de pages isolés sur un document de
  /// plusieurs centaines de pages) → texte=null + OCR requis.
  forceOcr?: boolean;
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
    numero: "65-60",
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
    // Le slug vie-publique (vp-6425) est trompeur : le PDF contient
    // la loi n° 2023-21 du 29 décembre 2023, qui abroge la loi
    // n° 2009-23 du 8 juillet 2009. Scan sans couche texte : texte
    // OCRisé via scripts/ocr-legal.ts --id <uuid>.
    url: "https://www.vie-publique.sn/docs/ce23ee17-0972-4f38-bbe9-a5391b4a7b84/code-construction-senegal.pdf",
    source: "vie-publique",
    updateId: "f2b242be-8382-44c2-8306-0f8e040a267e",
    titre: "Loi n°2023-21 du 29 décembre 2023 portant Code de la Construction",
    type: "loi",
    numero: "2023-21",
    resume:
      "Code de la construction du Sénégal — loi n° 2023-21 du 29 décembre 2023, abrogeant la loi n° 2009-23 du 8 juillet 2009. Texte OCRisé.",
    juridiction: "Sénégal — Vie-Publique.sn",
    matiere: "administratif",
    statut: "en_vigueur",
    dateAdoption: "2023-12-29",
    tags: ["vie-publique", "code", "construction"],
  },
  {
    // Code général des Impôts consolidé « CGI-2025 » (collection
    // type=code de vie-publique.sn, doc 14620).
    url: "https://www.vie-publique.sn/docs/1d058251-97a1-4900-bade-27fe3af62dab/CGI-2025.pdf",
    source: "vie-publique",
    externalId: "vp-14620",
    titre: "Code général des Impôts (CGI)",
    type: "loi",
    numero: "2012-31",
    resume:
      "Code général des Impôts du Sénégal — texte consolidé mis à jour janvier 2025 (loi n° 2012-31 du 31 décembre 2012). Impôts directs et indirects, droits d'enregistrement, de timbre et taxes assimilées.",
    juridiction: "Sénégal — Direction générale des Impôts",
    matiere: "fiscal",
    statut: "modifie",
    dateAdoption: "2012-12-31",
    tags: ["vie-publique", "code", "fiscal", "impots"],
  },
  {
    // Code électoral consolidé 2023 (doc 7947) — scan 176 p., OCR requis.
    url: "https://www.vie-publique.sn/docs/60550432-af18-499e-b598-cff503cf32b6/code-electoral-2023-7947.pdf",
    source: "vie-publique",
    externalId: "vp-7947",
    titre: "Code électoral (édition 2023 consolidée)",
    type: "loi",
    numero: "2021-35",
    resume:
      "Code électoral du Sénégal consolidé : loi n° 2021-35 du 23 juillet 2021 modifiée par les lois n° 2022-15 et n° 2023-16, ainsi que les décrets associés.",
    juridiction: "Sénégal — Ministère de l'Intérieur",
    matiere: "electoral",
    statut: "modifie",
    dateAdoption: "2021-07-23",
    tags: ["vie-publique", "code", "electoral"],
    forceOcr: true, // scan 176 p. : la couche texte ne contient que des en-têtes
  },
  {
    // Code de l'urbanisme = loi n° 2023-20, publiée au JO n° 7694
    // (doc 441, scan 44 p.) — OCR requis.
    url: "https://www.vie-publique.sn/docs/71b0befa-738a-4e6e-8d4e-3124d492a710/JO-7694-du-17-janvier-2024.pdf",
    source: "vie-publique",
    externalId: "vp-441",
    titre: "Code de l'urbanisme (loi n° 2023-20 du 29 décembre 2023)",
    type: "loi",
    numero: "2023-20",
    resume:
      "Code de l'urbanisme du Sénégal — loi n° 2023-20 du 29 décembre 2023, publiée au Journal Officiel n° 7694 du 17 janvier 2024.",
    juridiction: "Sénégal",
    matiere: "administratif",
    statut: "en_vigueur",
    dateAdoption: "2023-12-29",
    datePublication: "2024-01-17",
    tags: ["vie-publique", "code", "urbanisme"],
  },
  {
    // Code de la sécurité sociale — version de base (doc 435).
    // La loi modificative n° 97-05 (doc vp-7616) existe déjà dans le
    // corpus et sera OCRisée séparément.
    url: "https://www.vie-publique.sn/docs/9404d49a-5a8d-4d46-9446-890348bcd002/code-securite-social-senegal.pdf",
    source: "vie-publique",
    externalId: "vp-435",
    titre: "Code de la sécurité sociale",
    type: "loi",
    numero: "73-37",
    resume:
      "Code de la sécurité sociale du Sénégal (loi n° 73-37 du 31 juillet 1973), modifié notamment par la loi n° 97-05 du 10 mars 1997.",
    juridiction: "Sénégal — Ministère du Travail",
    matiere: "social",
    statut: "modifie",
    dateAdoption: "1973-07-31",
    tags: ["vie-publique", "code", "securite-sociale"],
  },
  {
    // Nouveau Code du travail = JO Loi n° 2026-18 du 3 septembre 2026,
    // publié par la DGTSS (Ministère du Travail). Remplace le code
    // d'origine (loi n° 97-17) dont le texte est déjà au corpus
    // (source justice, codedutravail.pdf).
    url: "https://dgtss.gouv.sn/wp-content/uploads/simple-file-list/Cadre-juridique/Lois/JO-Loi-n%C2%B0-2026-18-du-03-septembre-2026-portant-Code-du-Travail.pdf",
    source: "dgtss",
    titre: "Code du travail (loi n° 2026-18 du 3 septembre 2026)",
    type: "loi",
    numero: "2026-18",
    resume:
      "Nouveau Code du travail du Sénégal — loi n° 2026-18 du 3 septembre 2026, publiée au Journal Officiel. Remplace le code issu de la loi n° 97-17 du 1er décembre 1997.",
    juridiction: "Sénégal — Ministère du Travail (DGTSS)",
    matiere: "social",
    statut: "en_vigueur",
    dateAdoption: "2026-09-03",
    tags: ["dgtss", "code", "travail"],
  },
  {
    // Nouveau Code de la sécurité sociale = JO Loi n° 2026-19 du
    // 3 septembre 2026 (DGTSS). Les versions antérieures (loi
    // 73-37 / vp-435 et loi modificative 97-05) sont déjà au corpus.
    url: "https://dgtss.gouv.sn/wp-content/uploads/simple-file-list/Cadre-juridique/Lois/JO-Loi-2026-19-du-03-septembre-2026-portant-CODE-SECURITE-SOCIALE.pdf",
    source: "dgtss",
    titre: "Code de la sécurité sociale (loi n° 2026-19 du 3 septembre 2026)",
    type: "loi",
    numero: "2026-19",
    resume:
      "Nouveau Code de la sécurité sociale du Sénégal — loi n° 2026-19 du 3 septembre 2026, publiée au Journal Officiel. Remplace le code issu de la loi n° 73-37 du 31 juillet 1973.",
    juridiction: "Sénégal — Ministère du Travail (DGTSS)",
    matiere: "social",
    statut: "en_vigueur",
    dateAdoption: "2026-09-03",
    tags: ["dgtss", "code", "securite-sociale"],
  },
  {
    // Loi modificative de la sécurité sociale (loi 97-17) publiée
    // par la DGTSS — PDF JO numérisé.
    url: "https://dgtss.gouv.sn/wp-content/uploads/simple-file-list/Cadre-juridique/Lois/Loi-abrogeant-et-completant-certaines-dispositions-de-la-loi-97-17.pdf",
    source: "dgtss",
    titre: "Loi abrogeant et complétant certaines dispositions de la loi n° 97-17",
    type: "loi",
    resume:
      "Loi abrogeant et complétant certaines dispositions de la loi n° 97-17 (sécurité sociale). Publiée par la DGTSS.",
    juridiction: "Sénégal — Ministère du Travail (DGTSS)",
    matiere: "social",
    statut: "inconnu",
    tags: ["dgtss", "securite-sociale"],
  },
  {
    // Code de la presse = loi n° 2017-27 du 13 juillet 2017
    // (doc vie-publique 7519). PDF de 23 Mo probablement scanné :
    // OCR requis via scripts/ocr-legal.ts si pas de couche texte.
    url: "https://www.vie-publique.sn/docs/23bb9e00-6473-499c-80f8-870c56ba7b1d/loi-2017-27-portant-code-de-la-presse.pdf",
    source: "vie-publique",
    externalId: "vp-7519",
    titre: "Code de la Presse (loi n° 2017-27 du 13 juillet 2017)",
    type: "loi",
    numero: "2017-27",
    resume:
      "Code de la presse du Sénégal — loi n° 2017-27 du 13 juillet 2017. Régit les professionnels des médias et les entreprises de presse (écrite, audiovisuelle, en ligne) : statut des journalistes, agrément des entreprises, autorégulation, régulation audiovisuelle, sanctions administratives et pénales.",
    juridiction: "Sénégal — Ministère de la Communication",
    matiere: "autre",
    statut: "modifie",
    dateAdoption: "2017-07-13",
    tags: ["vie-publique", "code", "presse", "medias"],
  },
  {
    // Code de procédure pénale consolidé (doc 7945, type « code ») —
    // absent du corpus : seules les lois modificatives y figuraient.
    url: "https://www.vie-publique.sn/docs/86d88dc3-100a-46b0-949a-d4d9cb234c53/code-de-procedure-penale-senegal-7945.pdf",
    source: "vie-publique",
    externalId: "vp-7945",
    titre: "Code de procédure pénale",
    type: "autre",
    numero: "65-61",
    resume:
      "Code de procédure pénale du Sénégal (loi n° 65-61 du 21 juillet 1965), édition consolidée actualisée. Garde à vue, instruction, juridictions pénales, voies de recours.",
    juridiction: "Sénégal — Ministère de la Justice",
    matiere: "penal",
    statut: "modifie",
    dateAdoption: "1965-07-21",
    tags: ["vie-publique", "code", "procedure-penale"],
  },
  {
    // Loi n° 2008-12 protection des données personnelles
    // (doc 438, type « code »).
    url: "https://www.vie-publique.sn/docs/b1d86a17-d452-4546-a8a4-3fff87c1b05a/Loi%20n%C2%B0%202008-12%20du%2025%20janvier%202008%20protection%20donn%C3%A9es%20personelles.pdf",
    source: "vie-publique",
    externalId: "vp-438",
    titre: "Loi n° 2008-12 du 25 janvier 2008 relative à la protection des données à caractère personnel",
    type: "loi",
    numero: "2008-12",
    resume:
      "Loi sénégalaise relative à la protection des données à caractère personnel : consentement, droits des personnes, obligations des responsables de traitement, sanctions. Complète la loi n° 2008-11 sur la cybercriminalité.",
    juridiction: "Sénégal",
    matiere: "autre",
    statut: "en_vigueur",
    dateAdoption: "2008-01-25",
    tags: ["vie-publique", "donnees-personnelles", "vie-privee", "numerique"],
  },
  {
    // Loi organique 2017-09 sur la Cour suprême (abroge la loi 2008-35) :
    // absente du corpus (seules 2008-35 et 2022-16 y figuraient).
    // Le PDF jafbase est l'édition « projet + exposé des motifs + texte »
    // publiée par la Direction des relations avec les institutions.
    url: "https://www.jafbase.fr/docAfrique/Senegal/loi%20organique%20cour%20supr%c3%aame%20S%c3%a9n%c3%a9gal.pdf",
    source: "jafbase",
    externalId: "jafbase-sn-lo-2017-09",
    titre: "Loi organique n° 2017-09 du 17 janvier 2017 abrogeant et remplaçant la loi organique n° 2008-35 du 8 août 2008 sur la Cour suprême",
    type: "loi",
    numero: "2017-09",
    resume:
      "Loi organique n° 2017-09 du 17 janvier 2017 sur la Cour suprême du Sénégal : organisation, composition, attributions, procédure devant la Cour et commissions juridictionnelles. Comprend le décret de présentation du projet et l'exposé des motifs.",
    juridiction: "Sénégal — Cour suprême",
    matiere: "administratif",
    statut: "modifie",
    dateAdoption: "2017-01-17",
    tags: ["jafbase", "loi-organique", "cour-supreme", "justice"],
    clean: stripPageMarkers,
  },
  {
    // Convention franco-sénégalaise de coopération en matière judiciaire
    // (Paris, 29 mars 1974) — scan 22 p. : OCR requis.
    url: "https://www.jafbase.fr/docAfrique/Senegal/Convention.pdf",
    source: "jafbase",
    externalId: "jafbase-sn-convention-judiciaire-1974",
    titre: "Convention de coopération en matière judiciaire entre la France et le Sénégal (Paris, 29 mars 1974)",
    type: "reglement",
    resume:
      "Convention de coopération en matière judiciaire entre le Gouvernement de la République française et le Gouvernement de la République du Sénégal, signée à Paris le 29 mars 1974 : entraide judiciaire, signification des actes, commissions rogatoires, exequatur des décisions, extradition.",
    juridiction: "Sénégal — France (convention bilatérale)",
    matiere: "civil",
    statut: "en_vigueur",
    dateAdoption: "1974-03-29",
    tags: ["jafbase", "convention", "france", "entraide-judiciaire", "traite"],
    forceOcr: true,
  },
  {
    // Loi 1981-21 (loyer illicite) : le texte stocké ne contient que
    // des en-têtes de pages — le PDF est un scan 19 p. → OCR requis.
    url: "https://www.vie-publique.sn/docs/6606eb1f-f208-4dc1-85be-612e18e1e6e5/loi-n-1981-21-du-25-juin-1981-reprimant-la-hausse-illicite-du-loyer-des-locaux-a-usage-d-habitation-6140.pdf",
    source: "vie-publique",
    updateId: "484b537b-c9fc-49c5-9d93-3e55894122e5",
    titre: "Loi n° 1981-21 du 25 juin 1981 réprimant la hausse illicite du loyer des locaux à usage d'habitation",
    type: "loi",
    numero: "1981-21",
    resume:
      "Loi réprimant la hausse illicite du loyer des locaux à usage d'habitation — encadre les augmentations de loyer et les rapports locatifs au Sénégal.",
    juridiction: "Sénégal",
    matiere: "civil",
    statut: "en_vigueur",
    dateAdoption: "1981-06-25",
    tags: ["vie-publique", "baux", "logement", "loyer"],
    forceOcr: true,
  },
];

async function main() {
  const only = arg("only");
  for (const e of ENTRIES) {
    if (only && !`${e.source} ${e.externalId || ""} ${e.url}`.includes(only)) continue;
    console.log(`\n=== ${e.titre} (${e.url})`);
    try {
      await processEntry(e);
    } catch (err) {
      console.error(`    ERREUR : ${(err as Error).message} — ignorée, on continue.`);
    }
  }
  await publicPrisma.$disconnect();
}

async function processEntry(e: ManualEntry) {
    const { body } = await fetchPolite(e.url, jar, { binary: true, delay: 400 });
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body as ArrayBuffer);
    let texte = await pdfToText(buf);
    // On retire les marqueurs de page « -- N of M -- » puis on
    // applique le nettoyage spécifique : un scan sans couche texte
    // ne doit jamais être stocké comme « texte ».
    if (e.clean) texte = e.clean(texte);
    texte = stripPageMarkers(texte);
    const isScan = e.forceOcr || texte.length < 500;
    console.log(`    PDF ${(buf.length / 1024).toFixed(0)} Ko → texte ${texte.length} car.${isScan ? " (scan)" : ""}`);

    // Upsert sur un scan déjà OCRisé : on conserve le texte et les
    // métadonnées d'OCR existants au lieu de réécrire null.
    let preserved: { texte: string | null; metadata: unknown } | null = null;
    if (!DRY_RUN && !e.updateId && isScan) {
      const extId = e.externalId ?? e.url;
      const existing = await publicPrisma.legalDocument.findFirst({
        where: { source: e.source, externalId: extId },
        select: { texte: true, metadata: true },
      });
      if ((existing?.texte?.length ?? 0) > 500) {
        preserved = existing as { texte: string | null; metadata: unknown };
      }
    }
    const keepUpsertTexte = isScan && !!preserved;
    const preservedMeta =
      preserved?.metadata && typeof preserved.metadata === "object"
        ? (preserved.metadata as Record<string, unknown>)
        : {};

    const meta = {
      pdfUrl: e.url,
      ocrNeeded: isScan && !keepUpsertTexte,
      ...(e.updateId ? { majManuelle: new Date().toISOString().slice(0, 10) } : {}),
    };

    if (DRY_RUN) {
      console.log(`    dry-run : ${texte.slice(0, 80).replace(/\n/g, " ")}…`);
      return;
    }

    if (e.updateId) {
      // Préserve les métadonnées existantes (pdfUrl d'origine…).
      const existing = await publicPrisma.legalDocument.findUnique({
        where: { id: e.updateId },
        select: { metadata: true, texte: true },
      });
      // Scan : on conserve un éventuel texte OCR existant plutôt que
      // d'écraser par null (le OCR sera relancé via ocr-legal --id).
      const keepTexte = isScan && (existing?.texte?.length ?? 0) > 500;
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
          ...(keepTexte ? {} : { texte: isScan ? null : texte }),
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
            ocrNeeded: isScan && !keepTexte,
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
        texte: isScan ? (keepUpsertTexte ? preserved!.texte : null) : texte,
        juridiction: e.juridiction,
        matiere: e.matiere,
        source: e.source,
        externalId: e.externalId ?? e.url,
        sourceUrl: e.url,
        statut: e.statut,
        dateAdoption: e.dateAdoption,
        datePublication: e.datePublication,
        tags: e.tags,
        metadata: { ...preservedMeta, ...meta },
      } as LegalDocInput);
      console.log(`    upserté : ${e.source} / ${e.externalId ?? e.url}`);
    }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
