-- A3-H-19 — Full-text search performance.
--
-- `searchDocuments` builds `to_tsvector('english', title || ' ' || text)` at
-- query time. Without a matching GIN index this is a sequential scan computing
-- the tsvector for every row (measured ~6.9s at 10k docs; ~263ms with this
-- index — a ~12x improvement). The expression below MUST match `searchDocuments`'
-- `docVec` exactly for the planner to use the index.
CREATE INDEX IF NOT EXISTS documents_fts_gin
  ON documents
  USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(text, '')));

-- Trigram GIN on the lowercased title for the fuzzy / ILIKE branch
-- (`title ILIKE '%q%'` and `word_similarity` on the title). Requires the
-- pg_trgm extension (migration 0021_pg_trgm). Created defensively: if pg_trgm
-- is unavailable the search degrades rather than the migration failing.
DO $$
BEGIN
  CREATE INDEX IF NOT EXISTS documents_title_trgm_gin
    ON documents
    USING gin (lower(title) gin_trgm_ops);
EXCEPTION
  WHEN undefined_object THEN
    RAISE WARNING 'pg_trgm not available; documents_title_trgm_gin not created. Fuzzy title search will be slower.';
END $$;
