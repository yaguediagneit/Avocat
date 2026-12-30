-- Index trigrammes (pg_trgm) pour la recherche plein texte du corpus
-- juridique : les filtres `contains` de Prisma deviennent des ILIKE
-- '%mot%' qui bénéficient fortement d'un index GIN trigramme.
-- Idempotent : CREATE … IF NOT EXISTS, rejouable à chaque déploiement
-- via `prisma db execute` dans docker-entrypoint.sh.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS legal_documents_titre_trgm
  ON legal_documents USING gin (titre gin_trgm_ops);
CREATE INDEX IF NOT EXISTS legal_documents_numero_trgm
  ON legal_documents USING gin (numero gin_trgm_ops);
CREATE INDEX IF NOT EXISTS legal_documents_resume_trgm
  ON legal_documents USING gin (resume gin_trgm_ops);
CREATE INDEX IF NOT EXISTS legal_documents_texte_trgm
  ON legal_documents USING gin (texte gin_trgm_ops);
CREATE INDEX IF NOT EXISTS legal_documents_juridiction_trgm
  ON legal_documents USING gin (juridiction gin_trgm_ops);
CREATE INDEX IF NOT EXISTS legal_documents_matiere_trgm
  ON legal_documents USING gin (matiere gin_trgm_ops);
