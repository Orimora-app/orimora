-- Global, instance-wide key/value settings. Introduced for the backup-
-- encryption public key (DR-8), but generic. NOT per-team.
--
-- Hand-written + idempotent per migrations/README.md (snapshot drift makes
-- `drizzle-kit generate` emit a cumulative, unusable diff).

CREATE TABLE IF NOT EXISTS "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb,
	"updated_at" timestamptz NOT NULL DEFAULT NOW()
);
