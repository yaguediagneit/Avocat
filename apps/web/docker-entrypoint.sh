#!/bin/sh
set -e

echo "Synchronisation du schema public..."
n=0
# legal-fts-pre.sql d'abord : db push ne sait pas altérer une colonne générée.
until npx prisma db execute --schema=./prisma/schema/public.prisma --file=scripts/legal-fts-pre.sql   && npx prisma db push --schema=./prisma/schema/public.prisma --skip-generate; do
  n=$((n + 1))
  if [ "$n" -ge 30 ]; then
    echo "PostgreSQL injoignable apres 30 tentatives."
    exit 1
  fi
  echo "En attente de PostgreSQL... ($n)"
  sleep 2
done

echo "Index trigrammes du corpus juridique (arrière-plan)..."
# Idempotent : pg_trgm + index GIN sur legal_documents (recherche ILIKE)
# + colonne search_vector tsvector + index FTS. Le build de la colonne
# générée et des index GIN peut prendre plusieurs minutes sur un gros
# corpus : on le lance en arrière-plan pour ne pas bloquer le healthcheck
# (sinon le conteneur est tué → 502). Les recherches basculent sur le
# FTS dès que la colonne existe ; sinon repli ILIKE (legalSearchFts).
( npx prisma db execute --schema=./prisma/schema/public.prisma --file=scripts/legal-indexes.sql \
  && echo "Index corpus juridique OK." \
  || echo "ATTENTION : echec creation des index legal_documents (voir logs ci-dessus)." ) &

echo "Synchronisation des schemas tenants..."
# Idempotent : crée les tables/colonnes manquantes dans chaque schéma tenant.
# Non bloquant : un échec est journalisé mais n'empêche pas le démarrage.
node scripts/push-tenant-schema.js || echo "ATTENTION : echec de la synchronisation des schemas tenants (voir logs ci-dessus)."

exec node server.js
