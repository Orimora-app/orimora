-- Performance: Composite index for the sidebar bulk document query.
--
-- The layout loader now loads all team documents in a single query:
--   SELECT ... FROM documents
--   WHERE team_id = $1 AND deleted_at IS NULL AND archived_at IS NULL
--   ORDER BY collection_id, sort_order, created_at
--
-- The composite index below covers this pattern efficiently:
-- PostgreSQL can use it for the team_id lookup and then scan in
-- (collection_id, sort_order, created_at) order, avoiding a filesort.
--
-- IF NOT EXISTS makes the migration idempotent.
-- NOTE: On large production tables run this manually with CONCURRENTLY
--       to avoid a table-lock:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "documents_sidebar_idx" ...

CREATE INDEX IF NOT EXISTS "documents_sidebar_idx"
  ON "documents" USING btree ("team_id", "collection_id", "sort_order", "created_at")
  WHERE "deleted_at" IS NULL AND "archived_at" IS NULL;
