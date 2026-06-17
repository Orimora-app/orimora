-- Bilingual full-text search — German FTS index alongside the existing English one.
--
-- `searchDocuments` (services/search.ts) builds BOTH
--   to_tsvector('english', title || ' ' || text)   -- index documents_fts_gin (0075)
--   to_tsvector('german',  title || ' ' || text)   -- index documents_fts_de_gin (this)
-- and ORs the two matches, so content is found in either language with proper
-- stemming and stop-word handling per language.
--
-- The expression below MUST match `searchDocuments`' `docVecDe` exactly, or the
-- planner falls back to a sequential scan (A3-H-19 regression). `german` is a
-- built-in Postgres text-search configuration (like `english`), so no extension
-- guard is needed — mirrors 0075's English index.
CREATE INDEX IF NOT EXISTS documents_fts_de_gin
  ON documents
  USING gin (to_tsvector('german', coalesce(title, '') || ' ' || coalesce(text, '')));
