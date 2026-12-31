-- Index et extension pour la recherche juridique plein texte.
-- Idempotent : CREATE … IF NOT EXISTS / OR REPLACE, rejouable à
-- chaque déploiement via `prisma db execute` dans docker-entrypoint.sh.
--
-- Stratégie :
--   1. pg_trgm  → index GIN trigrammes pour les ILIKE '%mot%' et la
--      tolérance aux fautes de frappe (similarity).
--   2. unaccent + colonne `search_vector` tsvector GÉNÉRÉE
--      (GENERATED ALWAYS AS … STORED, pondération titre A / resume B /
--      texte C — métadonnées exclues) + index GIN. La colonne est déclarée
--      `Unsupported("tsvector")` dans le schéma Prisma : db push la
--      crée vide sur les nouvelles bases, le bloc DO ci-dessous la
--      remplace par la version générée ; sur les bases existantes
--      déjà générées, rien n'est refait (pas de rebuild à chaque
--      déploiement).
--   3. Index B-tree sur les facettes/filtres.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() est STABLE : on le rend IMMUTABLE via un wrapper pour
-- pouvoir l'utiliser dans une colonne générée / un index d'expression.
CREATE OR REPLACE FUNCTION immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Colonne tsvector générée (pondérée). Ne porte QUE sur le contenu
-- éditorial (titre/numéro A, résumé B, texte C) : les métadonnées
-- facettées (juridiction, matière, source, statut) sont exclues pour
-- que chaque résultat contienne réellement les termes recherchés —
-- sinon « penal » remonterait tous les docs matiere='penal', « justice »
-- toute la source Justice, « sénégal » presque tout le corpus.
-- Recréée si absente, non générée, ou générée avec l'ancienne
-- expression incluant les métadonnées.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'legal_documents'
      AND column_name = 'search_vector'
      AND is_generated = 'ALWAYS'
      AND generation_expression NOT LIKE '%juridiction%'
  ) THEN
    ALTER TABLE legal_documents DROP COLUMN IF EXISTS search_vector;
    ALTER TABLE legal_documents
      ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('french', immutable_unaccent(coalesce(titre, '') || ' ' || coalesce(numero, ''))), 'A')
        || setweight(to_tsvector('french', immutable_unaccent(coalesce(resume, ''))), 'B')
        || setweight(to_tsvector('french', immutable_unaccent(coalesce(texte, ''))), 'C')
      ) STORED;
  END IF;
END $$;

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
