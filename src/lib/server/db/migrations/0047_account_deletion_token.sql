-- Account-deletion confirmation token (F-03-006).
--
-- Closes "Account-Loss-by-Click": pre-fix `POST /api/users.delete` deleted
-- (anonymised + suspended) the caller's account on a single Cookie-authenticated
-- request. SameSite=Lax does NOT block top-level form-submits, so a phishing
-- page with `<form action="/api/users.delete" method="POST">` triggered from
-- the same first-party tab could nuke a user's account in one click — same
-- class as the classical CSRF account-deletion vulnerability.
--
-- Defense (mirror of the email-change confirm-flow added by F-01-003): the
-- POST endpoint becomes a "request" step which generates a hashed, short-
-- lived token and emails the live confirmation link to the user's address.
-- Only following that link — proving the user controls the inbox in addition
-- to the session — actually deletes the account.
--
-- Schema mirrors `email_change_token` in shape (separate columns instead of
-- a generic `confirmation_tokens` table) for two reasons:
--   1. Each token type has different TTL / lifecycle / cleanup semantics
--      and a JOIN-less single-row lookup is the smallest unit of work.
--   2. A user can only have ONE pending account-deletion request at a time;
--      requesting a new one overwrites the old (mirror of email-change).
--
-- TTL choice (1 h, hard-coded in the service, NOT in this migration): shorter
-- than email-change (24 h) because account deletion is irreversible-ish
-- (anonymisation + suspend, no soft-delete restore window in this codebase
-- yet), so the window of opportunity for a leaked email link to be replayed
-- by a third party should be minimised.
--
-- IF NOT EXISTS guards make the migration safely re-runnable.

ALTER TABLE "users"
	ADD COLUMN IF NOT EXISTS "account_deletion_token" text;

ALTER TABLE "users"
	ADD COLUMN IF NOT EXISTS "account_deletion_token_expires_at" timestamp with time zone;
