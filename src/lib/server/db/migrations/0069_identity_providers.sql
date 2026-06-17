-- E2.1: per-team identity-provider config (OIDC/SAML). The provider config
-- (incl. client secret) is stored AES-256-GCM encrypted at rest; only metadata
-- is read back in clear. Idempotent (IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS "identity_providers" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "team_id"          uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "type"             text NOT NULL,
  "display_name"     text NOT NULL,
  "config_encrypted" text NOT NULL,
  "enabled"          boolean NOT NULL DEFAULT false,
  "allowed_domains"  jsonb,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "identity_providers_type_check" CHECK ("type" IN ('oidc', 'saml'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "identity_providers_team_idx" ON "identity_providers" ("team_id");
