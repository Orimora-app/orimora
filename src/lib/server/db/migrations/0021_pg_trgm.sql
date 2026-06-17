-- Fuzzy / trigram search (K.07) — used by searchDocuments word_similarity
-- Falls CREATE EXTENSION fehlschlägt (kein superuser), wird die Suche degradiert statt zu crashen
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE WARNING 'pg_trgm extension could not be created (insufficient privileges). Fuzzy search will be unavailable. Run as superuser: CREATE EXTENSION IF NOT EXISTS pg_trgm;';
END $$;
