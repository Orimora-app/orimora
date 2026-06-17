-- F-03-021: storage-quota foundation — generalised storage_objects table
-- as the single source-of-truth for byte accounting plus per-team hard
-- limits and per-user soft limits.
--
-- ARCHITECTURE
-- ============
-- Pre-fix only `attachments` carried a `size` column, and that was the
-- only file-write path with byte-tracking at all. Avatars (`/avatars/…`)
-- and team logos (`/logos/…`) wrote straight to disk with no DB record,
-- so any quota aggregation that aggregated `attachments.size` alone would
-- silently under-count those two categories.
--
-- `storage_objects` generalises the byte-accounting pattern: every file
-- written to the local FS gets exactly one row whose `size_bytes` feeds
-- the quota maths, regardless of which subsystem owns the file. The
-- legacy tables (`attachments.size`, `users.avatar_url`, `teams.preferences.logoUrl`)
-- stay populated for backwards-compat reads — `storage_objects` is
-- *additive*. FK columns on `users.avatar_storage_object_id` and
-- `teams.logo_storage_object_id` join the two worlds; `attachments`
-- joins via `(team_id, owner = created_by_id, kind = 'attachment')`
-- without needing a structural change.
--
-- FK CASCADE MATRIX
-- =================
-- storage_objects.team_id          → teams(id)            CASCADE
--   (deleting a team purges all its storage rows; matches `attachments`
--    behaviour and lets the FS-side delete script use storage_objects as
--    the authoritative deletion-roster.)
-- storage_objects.owner_user_id    → users(id)            SET NULL
--   (a deleted user's uploads stay billed to the team — they outlive the
--    uploader, same rationale as `documents.created_by_id → SET NULL`.)
-- users.avatar_storage_object_id   → storage_objects(id)  SET NULL
-- teams.logo_storage_object_id     → storage_objects(id)  SET NULL
--   (FK is a back-reference for fast lookup; if the storage row is
--    purged out-of-band the column nulls cleanly without breaking the
--    user/team row itself.)
--
-- QUOTA SEMANTICS
-- ===============
-- teams.storage_quota_bytes            — NULL ⇒ DEFAULT_TEAM_STORAGE_QUOTA_BYTES
--   from env. Team-level HARD limit; uploads exceeding it return 413.
-- users.storage_soft_limit_bytes       — NULL ⇒ unlimited within team quota.
--   Server-enforced as a SOFT limit using the notice-then-block protocol:
--     * Uploads beyond limit succeed once, set `storage_notice_acknowledged_at = NOW()`.
--     * Subsequent uploads while still over the limit return 413 until
--       the user is back under the threshold OR an admin resets the
--       notice (sets `storage_notice_acknowledged_at = NULL`).
-- users.storage_notice_acknowledged_at — see above. NULL = "user has not
--   yet been notified about their soft-limit breach".
--
-- BACKFILL
-- ========
-- This migration is structural only. Backfilling `storage_objects` rows
-- for pre-existing attachments / avatars / logos requires `fs.stat()`
-- on the upload directory and runs from a separate Node script
-- (`scripts/backfill-storage-objects.mjs`). The schema is idempotent
-- and the runtime quota service tolerates missing rows (treats them as
-- 0 bytes) so the FS-aware backfill can be deferred without breaking
-- new uploads.

-- 1) ENUM ─────────────────────────────────────────────────────────────
DO $$ BEGIN
	CREATE TYPE "storage_object_kind" AS ENUM ('attachment', 'avatar', 'team_logo');
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;

-- 2) storage_objects table ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "storage_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"team_id" uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
	"owner_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"kind" "storage_object_kind" NOT NULL,
	"url_path" text NOT NULL UNIQUE,
	"size_bytes" bigint NOT NULL CHECK ("size_bytes" >= 0),
	"created_at" timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "storage_objects_team_kind_idx"
	ON "storage_objects" ("team_id", "kind");
CREATE INDEX IF NOT EXISTS "storage_objects_owner_idx"
	ON "storage_objects" ("owner_user_id");

-- 3) Quota columns on teams ───────────────────────────────────────────
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "storage_quota_bytes" bigint
	CHECK ("storage_quota_bytes" IS NULL OR "storage_quota_bytes" >= 0);
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "logo_storage_object_id" uuid
	REFERENCES "storage_objects"("id") ON DELETE SET NULL;

-- 4) Quota columns on users ───────────────────────────────────────────
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "storage_soft_limit_bytes" bigint
	CHECK ("storage_soft_limit_bytes" IS NULL OR "storage_soft_limit_bytes" >= 0);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "storage_notice_acknowledged_at" timestamptz;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatar_storage_object_id" uuid
	REFERENCES "storage_objects"("id") ON DELETE SET NULL;
