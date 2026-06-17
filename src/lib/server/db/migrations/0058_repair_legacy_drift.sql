-- F-12-014 follow-up — idempotent repair of historically non-idempotent migrations.
--
-- Background: migrations 0037 / 0038 / 0039 were authored before the
-- "all migrations MUST be idempotent" convention landed. They used plain
-- `ALTER TABLE ... ADD COLUMN x` and `CREATE TABLE x` without IF NOT EXISTS,
-- and `__drizzle_migrations` was historically re-stamped on at least one
-- environment without the DDL actually executing (the F-12-014 class of
-- drift: hash recorded, but the schema change never landed).
--
-- The result: an environment can claim "all 57 migrations applied" while
-- physically missing columns like `webhook_deliveries.request_headers`,
-- `team_llm_configs.max_tokens`, `users.is_system_admin`, or even whole
-- tables like `group_capabilities` / `tag_permissions`. Symptoms are
-- silent: app boots, but the first INSERT / SELECT on the missing column
-- throws PostgresError 42703 at runtime.
--
-- This migration re-issues every DDL from 0037 / 0038 / 0039 in idempotent
-- form. On a clean environment it is a complete no-op (every IF NOT EXISTS
-- short-circuits). On a drifted environment it backfills exactly the
-- missing pieces without disturbing anything that is already in place.
--
-- After this lands, the migration runner's column-drift check (added in
-- the same PR — see scripts/lib/expected-tables.mjs:expectedCriticalColumns
-- and run-migrations.mjs:checkCriticalColumns) will continue to fail-fast
-- if a future migration regresses into the same trap.
--
-- Repair of 0040-0045 is NOT needed: those migrations were authored after
-- the idempotency convention and already use IF NOT EXISTS throughout.

-- ── 0037 ────────────────────────────────────────────────────────────────────
ALTER TABLE "team_llm_configs"
	ADD COLUMN IF NOT EXISTS "max_tokens" integer;

-- ── 0038 ────────────────────────────────────────────────────────────────────
ALTER TABLE "webhook_deliveries"
	ADD COLUMN IF NOT EXISTS "request_headers" text;
ALTER TABLE "webhook_deliveries"
	ADD COLUMN IF NOT EXISTS "response_headers" text;

-- ── 0039 ── users.is_system_admin ───────────────────────────────────────────
ALTER TABLE "users"
	ADD COLUMN IF NOT EXISTS "is_system_admin" boolean NOT NULL DEFAULT false;

-- Idempotent backfill: only flips false→true rows that still carry the
-- legacy role='admin'. Re-running after a previous successful migration
-- is a no-op (the WHERE clause matches zero rows once everyone is flipped).
UPDATE "users"
SET "is_system_admin" = true
WHERE "role" = 'admin' AND "is_system_admin" = false;

-- ── 0039 ── groups columns ─────────────────────────────────────────────────
ALTER TABLE "groups"
	ADD COLUMN IF NOT EXISTS "is_system" boolean NOT NULL DEFAULT false;
ALTER TABLE "groups"
	ADD COLUMN IF NOT EXISTS "description" text;
ALTER TABLE "groups"
	ADD COLUMN IF NOT EXISTS "color" text;

-- ── 0039 ── group_capabilities ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "group_capabilities" (
	"group_id"   uuid NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
	"capability" text NOT NULL,
	PRIMARY KEY ("group_id", "capability")
);
CREATE INDEX IF NOT EXISTS "group_capabilities_group_idx"
	ON "group_capabilities" ("group_id");

-- ── 0039 ── tag_permissions ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "tag_permissions" (
	"id"         uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
	"tag_id"     uuid        NOT NULL REFERENCES "tags"("id")   ON DELETE CASCADE,
	"team_id"    uuid        NOT NULL REFERENCES "teams"("id")  ON DELETE CASCADE,
	"user_id"    uuid                 REFERENCES "users"("id")  ON DELETE CASCADE,
	"group_id"   uuid                 REFERENCES "groups"("id") ON DELETE CASCADE,
	"permission" "permission_level"   NOT NULL DEFAULT 'read_write',
	"created_at" timestamptz NOT NULL DEFAULT now(),
	"updated_at" timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT "tag_perm_target_chk" CHECK (
		("user_id"  IS NOT NULL AND "group_id" IS NULL) OR
		("user_id"  IS NULL     AND "group_id" IS NOT NULL)
	)
);
CREATE INDEX        IF NOT EXISTS "tag_perm_tag_idx"      ON "tag_permissions" ("tag_id");
CREATE INDEX        IF NOT EXISTS "tag_perm_user_idx"     ON "tag_permissions" ("user_id");
CREATE INDEX        IF NOT EXISTS "tag_perm_group_idx"    ON "tag_permissions" ("group_id");
CREATE UNIQUE INDEX IF NOT EXISTS "tag_perm_user_unique"  ON "tag_permissions" ("tag_id", "user_id")  WHERE "user_id"  IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "tag_perm_group_unique" ON "tag_permissions" ("tag_id", "group_id") WHERE "group_id" IS NOT NULL;
