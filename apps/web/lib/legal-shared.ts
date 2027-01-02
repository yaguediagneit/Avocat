/* Constantes du corpus juridique — importables côté client
 * (ne pas y mettre de dépendance serveur : pas de Prisma, pas de zod). */

export const LEGAL_TYPES = [
  "constitution",
  "loi",
  "decret",
  "arrete",
  "reglement",
  "circulaire",
  "decision",
  "jurisprudence",
  "autre",
] as const;

export const LEGAL_TYPE_LABELS: Record<string, string> = {
  constitution: "Constitution",
  loi: "Loi",
  decret: "Décret",
  arrete: "Arrêté",
  reglement: "Règlement",
  circulaire: "Circulaire",
  decision: "Décision",
  jurisprudence: "Jurisprudence",
  autre: "Autre",
};

/// Sources officielles / partenaires du corpus.
export const LEGAL_SOURCES: Record<string, { nom: string; url?: string }> = {
  senlii: { nom: "SenLII", url: "https://senlii.org" },
  primature: { nom: "Primature — Lois et Règlements", url: "https://www.primature.sn" },
  "conseil-constitutionnel": { nom: "Conseil constitutionnel", url: "https://conseilconstitutionnel.sn" },
  "cour-supreme": { nom: "Cour suprême", url: "https://coursupreme.sn" },
  juricaf: { nom: "JURICAF", url: "https://juricaf.org" },
  "assemblee-nationale": { nom: "Assemblée nationale", url: "https://www.assemblee-nationale.sn" },
  justice: { nom: "Ministère de la Justice", url: "https://justice.sec.gouv.sn" },
  "vie-publique": { nom: "Vie-Publique.sn", url: "https://www.vie-publique.sn" },
  cners: { nom: "CNERS", url: "https://www.cners.sn" },
  "praxis-fwa": { nom: "Praxis FWA", url: "https://www.praxis-fwa.com" },
  dgtss: { nom: "DGTSS — Ministère du Travail", url: "https://dgtss.gouv.sn" },
  "drs-sfd": { nom: "DRS-SFD — Microfinance (Ministère des Finances)", url: "https://drs-sfd.gouv.sn" },
  jafbase: { nom: "JaFBase — Droit africain", url: "https://www.jafbase.fr" },
  jo: { nom: "Journal officiel", url: "https://jo.gouv.sn" },
  manuel: { nom: "Corpus manuel" },
  autre: { nom: "Autre" },
};

export const LEGAL_MATIERES = [
  "civil",
  "commercial",
  "social",
  "penal",
  "administratif",
  "fiscal",
  "constitutionnel",
  "electoral",
  "autre",
] as const;

export const LEGAL_MATIERE_LABELS: Record<string, string> = {
  civil: "Civil",
  commercial: "Commercial",
  social: "Social",
  penal: "Pénal",
  administratif: "Administratif",
  fiscal: "Fiscal",
  constitutionnel: "Constitutionnel",
  electoral: "Électoral",
  autre: "Autre",
};

export const LEGAL_STATUTS = [
  "en_vigueur",
  "modifie",
  "abroge",
  "remplace",
  "inconnu",
] as const;

export const LEGAL_STATUT_LABELS: Record<string, string> = {
  en_vigueur: "En vigueur",
  modifie: "Modifié",
  abroge: "Abrogé",
  remplace: "Remplacé",
  inconnu: "Inconnu",
};

export const LEGAL_RELATION_TYPES = [
  "modifie",
  "abroge",
  "cite",
  "remplace",
  "interpretation",
] as const;

export const LEGAL_RELATION_LABELS: Record<string, string> = {
  modifie: "Modifie",
  abroge: "Abroge",
  cite: "Cite",
  remplace: "Remplace",
  interpretation: "Interprète",
};

export const LEGAL_LANGUAGES = ["fr", "en", "autre"] as const;
