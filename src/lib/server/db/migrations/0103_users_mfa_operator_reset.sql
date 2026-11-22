-- Marks an account whose second factor was removed from the server shell.
--
-- `scripts/reset-mfa.mjs` is the last resort for an account that lost its
-- authenticator app and its backup codes (typically the only admin). It
-- deletes the TOTP secret and the backup codes and sets this timestamp. At the
-- next sign-in the app writes the audit entry `mfa.operator_reset`, shows the
-- account a notice and clears the mark. NULL = nothing pending.
--
-- Additive and nullable, so existing rows and a code rollback are unaffected.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "mfa_operator_reset_at" timestamp with time zone;
