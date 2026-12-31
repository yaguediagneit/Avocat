-- Pré-migration FTS du corpus juridique — exécutée AVANT `prisma db push`
-- dans docker-entrypoint.sh.
--
-- Pourquoi : le schéma Prisma déclare `searchVector Unsupported("tsvector")`
-- (optionnel). Or `db push` échoue en ALTER sur une colonne GENERATED
-- (Postgres refuse tout ALTER COLUMN sur les colonnes générées) → boucle
-- de retry → conteneur jamais démarré → 502.
--
-- Ce script convertit search_vector en colonne SIMPLE nullable
-- (DROP EXPRESSION, instantané, valeurs conservées). Le trigger, le
-- remplissage et les index sont faits en arrière-plan par
-- scripts/legal-indexes.sql après le push. Aucune table annexe :
-- `db push` voudrait la supprimer.
--
-- Idempotent, sûr à rejouer.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() est STABLE : wrapper IMMUTABLE requis pour index / fonctions
-- immutables.
CREATE OR REPLACE FUNCTION immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- Expression tsvector commune (contenu éditorial : titre+numéro A,
-- résumé B, texte C — métadonnées facettées exclues pour que chaque
-- résultat contienne réellement les termes recherchés).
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

DO $$
DECLARE
  gen_expr text;
BEGIN
  SELECT generation_expression INTO gen_expr
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'legal_documents'
      AND column_name = 'search_vector' AND is_generated = 'ALWAYS';
  IF NOT FOUND THEN RETURN; END IF;

  IF gen_expr LIKE '%juridiction%' THEN
    -- Ancienne expression (avec métadonnées) : on repart d'une colonne
    -- vide, remplie ensuite en arrière-plan.
    ALTER TABLE legal_documents DROP COLUMN search_vector;
    ALTER TABLE legal_documents ADD COLUMN search_vector tsvector;
  ELSE
    ALTER TABLE legal_documents ALTER COLUMN search_vector DROP EXPRESSION;
  END IF;
END $$;
