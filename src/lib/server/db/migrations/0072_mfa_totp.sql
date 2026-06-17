-- E2.5: TOTP MFA. Per-user encrypted TOTP secret + single-use backup codes.
-- "MFA enabled" = a mfa_totp row with confirmed_at set. Idempotent.
CREATE TABLE IF NOT EXISTS "mfa_totp" (
  "user_id"          uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "secret_encrypted" text NOT NULL,
  "confirmed_at"     timestamptz,
  "last_used_step"   bigint,
  "created_at"       timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mfa_backup_codes" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "code_hash"  text NOT NULL,
  "used_at"    timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mfa_backup_codes_user_idx" ON "mfa_backup_codes" ("user_id");
