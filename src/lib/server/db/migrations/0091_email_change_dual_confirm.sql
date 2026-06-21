-- EC-1: dual-confirmation email change.
-- The previous flow confirmed only the NEW address and notified the OLD one
-- after the fact — a hijacked session could re-bind the account before the
-- legitimate owner noticed. The change now requires BOTH the NEW address
-- (ownership) and the OLD address (authorisation) to confirm before it applies.
--
-- Replaces the single `email_change_token` with two hashed tokens + two
-- confirmation timestamps. The shared `email_change_token_expires_at` (24 h)
-- stays. In-flight single-token requests are cleared (clean cut — they only
-- ever held an unconfirmed pending change, no committed state is lost).
ALTER TABLE "users" ADD COLUMN "email_change_new_token" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_change_new_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_change_old_token" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email_change_old_confirmed_at" timestamp with time zone;--> statement-breakpoint
-- Clear any in-flight single-token request before dropping the old column.
UPDATE "users"
SET "pending_email" = NULL,
    "email_change_token_expires_at" = NULL
WHERE "pending_email" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email_change_token";
