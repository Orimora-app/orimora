-- ADR 0004 Phase 1.1 — make `users.role` nullable + drop default.
--
-- The column stays in place during the Sunset window so /api/v1/me can
-- keep emitting it (computed via `computeLegacyRole`) for external API
-- consumers (n8n, MCP clients). It is no longer the source of truth —
-- capabilities are. Phase 2 (v0.2.0) drops the column entirely.
--
-- Postgres treats DROP NOT NULL / DROP DEFAULT as idempotent: running
-- this migration twice on a column that is already nullable is a silent
-- no-op, so no IF NOT EXISTS guard is required.
--
-- Existing rows keep their current value (`admin` / `member` / `viewer`)
-- — the bootstrap's `migrateUserRoles` still uses them as the migration
-- hint for legacy users that have not yet been assigned to a group.
-- New users created via the post-Phase-1 code paths leave the column
-- NULL (Phase 1.3) and instead receive an explicit group membership.

ALTER TABLE "users" ALTER COLUMN "role" DROP NOT NULL;
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
