-- MCP OAuth 2.1 + Dynamic Client Registration (RFC 7591/7636/8414/9728).
-- Five tables backing the authorization server for /api/mcp. All secrets
-- (auth codes, access + refresh tokens) are stored as HMAC-SHA256 hashes,
-- never plaintext (mirrors api_keys.key_hash). Idempotent (IF NOT EXISTS).

-- ── Clients (DCR) ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "oauth_clients" (
  "id"                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_id"                  text NOT NULL UNIQUE,
  "client_name"                text NOT NULL,
  "redirect_uris"              jsonb NOT NULL,
  "scope"                      text NOT NULL DEFAULT 'mcp:read mcp:write',
  "token_endpoint_auth_method" text NOT NULL DEFAULT 'none',
  "software_id"                text,
  "software_version"           text,
  "created_at"                 timestamptz NOT NULL DEFAULT now(),
  "last_seen_at"               timestamptz,
  CONSTRAINT "oauth_clients_auth_method_check" CHECK ("token_endpoint_auth_method" = 'none')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_clients_created_idx" ON "oauth_clients" ("created_at");
--> statement-breakpoint

-- ── Authorization codes (PKCE) ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "oauth_authorization_codes" (
  "id"                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "code_hash"             text NOT NULL UNIQUE,
  "client_id"             text NOT NULL REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE,
  "user_id"               uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "team_id"               uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "redirect_uri"          text NOT NULL,
  "scope"                 text NOT NULL,
  "code_challenge"        text NOT NULL,
  "code_challenge_method" text NOT NULL DEFAULT 'S256',
  "expires_at"            timestamptz NOT NULL,
  "used_at"               timestamptz,
  "created_at"            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "oauth_auth_codes_challenge_method_check" CHECK ("code_challenge_method" = 'S256')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_auth_codes_expires_idx" ON "oauth_authorization_codes" ("expires_at");
--> statement-breakpoint

-- ── Access tokens ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "oauth_access_tokens" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "token_hash"   text NOT NULL UNIQUE,
  "token_prefix" text NOT NULL,
  "client_id"    text NOT NULL REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE,
  "user_id"      uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "team_id"      uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "scope"        text NOT NULL,
  "audience"     text NOT NULL DEFAULT 'mcp',
  "expires_at"   timestamptz NOT NULL,
  "revoked_at"   timestamptz,
  "last_used_at" timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_access_tokens_user_client_idx" ON "oauth_access_tokens" ("user_id", "client_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_access_tokens_expires_idx" ON "oauth_access_tokens" ("expires_at");
--> statement-breakpoint

-- ── Refresh tokens (rotation + reuse-detection) ────────────────────────────────
CREATE TABLE IF NOT EXISTS "oauth_refresh_tokens" (
  "id"                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "token_hash"           text NOT NULL UNIQUE,
  "client_id"            text NOT NULL REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE,
  "user_id"              uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "team_id"              uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "scope"                text NOT NULL,
  "replaced_by_token_id" uuid,
  "expires_at"           timestamptz NOT NULL,
  "revoked_at"           timestamptz,
  "created_at"           timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_refresh_tokens_user_client_idx" ON "oauth_refresh_tokens" ("user_id", "client_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "oauth_refresh_tokens_expires_idx" ON "oauth_refresh_tokens" ("expires_at");
--> statement-breakpoint

-- ── Consents ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "oauth_consents" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "client_id"  text NOT NULL REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE,
  "scope"      text NOT NULL,
  "granted_at" timestamptz NOT NULL DEFAULT now(),
  "revoked_at" timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_consents_user_client_idx" ON "oauth_consents" ("user_id", "client_id");
