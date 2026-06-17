-- E2.3: SCIM 2.0 provisioning. Per-team bearer tokens (hashed at rest, like
-- api_keys) + an IdP-supplied externalId on users and groups. Idempotent.
CREATE TABLE IF NOT EXISTS "scim_tokens" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "team_id"      uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "name"         text NOT NULL,
  "token_hash"   text NOT NULL UNIQUE,
  "token_prefix" text NOT NULL,
  "last_used_at" timestamptz,
  "revoked_at"   timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scim_tokens_team_idx" ON "scim_tokens" ("team_id");
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "external_id" text;
--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS "external_id" text;
--> statement-breakpoint
-- externalId is unique per team (only among rows that have one).
CREATE UNIQUE INDEX IF NOT EXISTS "users_team_external_id_uq"
  ON "users" ("team_id", "external_id") WHERE "external_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "groups_team_external_id_uq"
  ON "groups" ("team_id", "external_id") WHERE "external_id" IS NOT NULL;
