-- Marks a sign-in link that was not requested through the login form.
--
-- `scripts/login-link.mjs` lets an operator issue a link from inside the
-- container (first start without mail, or a later lockout) and sets
-- `issued_by = 'operator'`. When such a link is redeemed, /verify writes an
-- audit entry and shows the user a notice. NULL = requested by mail as before.
--
-- Additive and nullable, so existing rows and a code rollback are unaffected.
ALTER TABLE "magic_link_tokens" ADD COLUMN IF NOT EXISTS "issued_by" text;
