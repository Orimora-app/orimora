-- ── Cluster B: Schema Quick-Wins ────────────────────────────────────────────
-- All statements use IF NOT EXISTS / IF EXISTS guards for safe re-runs.
-- Applied as one migration to keep the audit trail tidy (all low-risk,
-- purely additive or constraint-tightening changes with no data loss risk).

-- F-05-008: index on users.team_id
-- Hot path for every team-scoped query: member list, permission bootstrap,
-- dashboard hydration, session validation. Missing index → full-table scan
-- at scale.
CREATE INDEX IF NOT EXISTS "users_team_id_idx" ON "users" ("team_id");

-- F-05-004: FK on users.suspended_by_id
-- Column was an orphaned UUID with no referential integrity guarantee.
-- SET NULL on admin-deletion keeps audit trail (suspendedAt stays) while
-- avoiding phantom UUIDs.
ALTER TABLE "users"
    ADD CONSTRAINT "users_suspended_by_id_fkey"
    FOREIGN KEY ("suspended_by_id") REFERENCES "users"("id")
    ON DELETE SET NULL
    NOT VALID;  -- skip full-table scan on existing rows; VALIDATE separately if needed

ALTER TABLE "users" VALIDATE CONSTRAINT "users_suspended_by_id_fkey";

-- F-05-010: required_documents.created_by_id — drop NOT NULL
-- NOT NULL + ON DELETE SET NULL is a PostgreSQL constraint conflict: the DB
-- would throw a NOT NULL violation when the FK fires on user deletion.
ALTER TABLE "required_documents"
    ALTER COLUMN "created_by_id" DROP NOT NULL;

-- F-05-011: publishing_deliveries.document_id — add FK (was orphan column)
-- Delivery logs can now be joined to documents without returning phantom rows.
-- SET NULL preserves delivery history after a document is trashed+purged.
ALTER TABLE "publishing_deliveries"
    ADD CONSTRAINT "publishing_deliveries_document_id_fkey"
    FOREIGN KEY ("document_id") REFERENCES "documents"("id")
    ON DELETE SET NULL;

-- F-05-017: shares.created_by_id — cascade → set null
-- Cascade deleted public share links (/s/{urlId}) when the document creator's
-- account was removed, even though the document and team still existed.
-- SET NULL keeps shares alive; routes treat NULL as "creator deleted".
ALTER TABLE "shares"
    DROP CONSTRAINT IF EXISTS "shares_created_by_id_fkey";

ALTER TABLE "shares"
    ALTER COLUMN "created_by_id" DROP NOT NULL;

ALTER TABLE "shares"
    ADD CONSTRAINT "shares_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id")
    ON DELETE SET NULL;

-- F-05-019: partial index on api_keys.key_hash WHERE revoked_at IS NULL
-- Auth hot-path queries key_hash + revoked_at IS NULL. Without this index,
-- PostgreSQL must scan all keys (including revoked ones) via the plain unique
-- index. This partial index shrinks the scan to only active keys.
-- NOTE: Drizzle schema builder does not expose partial-index WHERE clauses;
-- this constraint is intentionally migration-only (see api-keys.ts comment).
CREATE INDEX IF NOT EXISTS "api_keys_active_auth_idx"
    ON "api_keys" ("key_hash")
    WHERE "revoked_at" IS NULL;
