ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "pending_email" text,
  ADD COLUMN IF NOT EXISTS "email_change_token" text,
  ADD COLUMN IF NOT EXISTS "email_change_token_expires_at" timestamptz;
