-- F-05-009: webhook secrets must be encrypted at rest.
--
-- Pre-fix: webhooks.secret stored plain text. A DB-read breach (e.g.
-- backup leak, read-replica compromise, SQL-injection on an unrelated
-- table that escalates to a SELECT) hands the attacker every HMAC
-- signing secret in one shot. They can then forge `X-Orimora-Signature`
-- headers against any subscriber URL and trick automation pipelines
-- (n8n / Zapier / Make) into running attacker-controlled payloads as if
-- they came from Orimora.
--
-- Post-fix: a new nullable `secret_encrypted` column holds the AES-256-GCM
-- ciphertext (see src/lib/server/crypto.ts, `encrypt`). The service layer
-- (services/webhooks.ts) writes ONLY to `secret_encrypted` going forward
-- and sets the plain `secret` column to NULL. Reads prefer
-- `secret_encrypted` and fall back to `secret` for legacy rows; on each
-- such fallback read the row is lazily re-encrypted, so the plain column
-- drains to all-NULL without an external one-shot script.
--
-- The plain `secret` column is kept (nullable) until a follow-up
-- migration confirms all rows have non-NULL `secret_encrypted` and drops
-- it. That follow-up will land once production has rotated through all
-- webhooks at least once (or after a manual backfill — see the lazy-
-- re-encrypt path in services/webhooks.ts:resolveWebhookSecret).
--
-- Key material: re-uses `PUBLISHING_ENCRYPTION_KEY` rather than adding a
-- new env var. That key is already a required-in-prod 64-char hex secret
-- with the same threat model (rest-only AES-256-GCM for tenant
-- credentials) and the same blast radius if leaked.

ALTER TABLE "webhooks"
	ADD COLUMN IF NOT EXISTS "secret_encrypted" text;

ALTER TABLE "webhooks" ALTER COLUMN "secret" DROP NOT NULL;

COMMENT ON COLUMN "webhooks"."secret_encrypted" IS
	'F-05-009: AES-256-GCM ciphertext of the HMAC signing secret, format `hex(iv):hex(authTag):hex(ciphertext)`. Key: PUBLISHING_ENCRYPTION_KEY. NULL only on legacy rows that have not yet been touched by the lazy-re-encrypt path.';

COMMENT ON COLUMN "webhooks"."secret" IS
	'F-05-009 DEPRECATED: plain-text HMAC secret. Kept transiently for legacy rows. Set to NULL on every new write and on the first read of a legacy row that triggers lazy-re-encrypt. Will be dropped in a follow-up migration once production rows are all secret_encrypted-only.';
