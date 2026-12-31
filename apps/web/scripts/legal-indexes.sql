-- Index et extension pour la recherche juridique plein texte.
-- Idempotent : rejouable à chaque déploiement. Exécuté en ARRIÈRE-PLAN
-- par docker-entrypoint.sh (après `prisma db push`) — peut prendre
-- plusieurs minutes sur un gros corpus sans bloquer le démarrage.
--
-- Stratégie :
--   1. pg_trgm  → index GIN trigrammes pour les ILIKE '%mot%' et la
--      tolérance aux fautes de frappe (similarity / word_similarity).
--   2. unaccent + colonne `search_vector` tsvector SIMPLE (pondération
--      titre+numéro A / resume B / texte C — métadonnées exclues),
--      maintenue par TRIGGER avant INSERT/UPDATE + index GIN.
--      La conversion depuis l'ancienne colonne GÉNÉRÉE est faite par
--      scripts/legal-fts-pre.sql AVANT `db push` (db push ne sait pas
--      altérer une colonne générée → 502).
--   3. Index B-tree sur les facettes/filtres.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE OR REPLACE FUNCTION immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

CREATE OR REPLACE FUNCTION legal_documents_tsvector(
  titre text, numero text, resume text, texte text
)
RETURNS tsvector
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT setweight(to_tsvector('french', immutable_unaccent(
           coalesce($1, '') || ' ' || coalesce($2, ''))), 'A')
      || setweight(to_tsvector('french', immutable_unaccent(
           coalesce($3, ''))), 'B')
      || setweight(to_tsvector('french', immutable_unaccent(
           coalesce($4, ''))), 'C')
$$;

-- Trigger : maintien de search_vector à chaque écriture sur les champs
-- indexés (titre, numéro, résumé, texte). Les UPDATE sur d'autres
-- colonnes (statut, metadata, actif…) ne recalculent pas le vecteur.
CREATE OR REPLACE FUNCTION legal_documents_search_vector_trg()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.search_vector := legal_documents_tsvector(
    NEW.titre, NEW.numero, NEW.resume, NEW.texte);
  RETURN NEW;
END $$;

DO $$
BEGIN
  IF to_regclass('public.legal_documents') IS NULL THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'legal_documents_search_vector_tgr'
      AND tgrelid = 'public.legal_documents'::regclass
  ) THEN
    CREATE TRIGGER legal_documents_search_vector_tgr
      BEFORE INSERT OR UPDATE OF titre, numero, resume, texte
      ON legal_documents
      FOR EACH ROW EXECUTE FUNCTION legal_documents_search_vector_trg();
  END IF;

  -- Remplit les lignes sans vecteur (colonne fraîchement créée).
  UPDATE legal_documents
     SET search_vector = legal_documents_tsvector(titre, numero, resume, texte)
   WHERE search_vector IS NULL;
END $$;

DO $$
BEGIN
  IF to_regclass('public.legal_documents') IS NULL THEN RETURN; END IF;

  -- FTS.
  CREATE INDEX IF NOT EXISTS legal_documents_fts
    ON legal_documents USING gin (search_vector);

  -- Trigrammes (recherche ILIKE + similarité pour fautes de frappe).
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

  -- Filtres / facettes.
  CREATE INDEX IF NOT EXISTS legal_documents_type_idx
    ON legal_documents (type);
  CREATE INDEX IF NOT EXISTS legal_documents_source_idx
    ON legal_documents (source);
  CREATE INDEX IF NOT EXISTS legal_documents_statut_idx
    ON legal_documents (statut);
  CREATE INDEX IF NOT EXISTS legal_documents_matiere_idx
    ON legal_documents (matiere);
  CREATE INDEX IF NOT EXISTS legal_documents_juridiction_idx
    ON legal_documents (juridiction);
  CREATE INDEX IF NOT EXISTS legal_documents_date_publication_idx
    ON legal_documents ("datePublication" DESC NULLS LAST);
  CREATE INDEX IF NOT EXISTS legal_documents_actif_idx
    ON legal_documents (actif) WHERE actif;
END $$;
