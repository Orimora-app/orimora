-- Phase: PWA + Web Push
--
-- One row per (user, device-endpoint). A single user can register
-- multiple browsers (laptop + phone + work machine) and each registration
-- has a globally-unique endpoint URL issued by the push service
-- (Mozilla autopush, Google FCM, Apple WebPush). The endpoint is the
-- natural primary key candidate; we keep an `id` for FK and pagination
-- ergonomics and put a UNIQUE on `endpoint`.
--
-- p256dh + auth are the client-generated public-key material that the
-- server needs to encrypt push payloads (RFC 8291). They are NOT secret
-- and not personally identifiable beyond the subscription itself.
--
-- last_used_at is updated on every successful delivery; last_error_at +
-- last_error_message capture transient failures for diagnostics. A 410
-- Gone response from the push service deletes the row immediately
-- (subscription was revoked client-side).

CREATE TABLE IF NOT EXISTS "web_push_subscriptions" (
  "id"                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"           uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint"          text NOT NULL,
  "p256dh"            text NOT NULL,
  "auth"              text NOT NULL,
  "user_agent"        text,
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "last_used_at"      timestamptz,
  "last_error_at"     timestamptz,
  "last_error_message" text
);

CREATE UNIQUE INDEX IF NOT EXISTS "web_push_subscriptions_endpoint_uniq"
  ON "web_push_subscriptions" ("endpoint");

CREATE INDEX IF NOT EXISTS "web_push_subscriptions_user_idx"
  ON "web_push_subscriptions" ("user_id");
