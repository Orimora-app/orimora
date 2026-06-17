-- Team-enforced MFA (hard gate). A team can require every member to hold a
-- strong second factor (TOTP or passkey). SSO logins are exempt — the session's
-- auth_method records how the user signed in so the gate can skip federated logins.
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "enforce_mfa" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "auth_method" text;
