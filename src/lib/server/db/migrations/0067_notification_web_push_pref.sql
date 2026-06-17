-- F-21-009: per-user web-push channel preference. Defaults to true so existing
-- users keep their current behaviour (push was previously implicitly on whenever
-- in-app + a device subscription were active).
ALTER TABLE "notification_preferences" ADD COLUMN IF NOT EXISTS "web_push" boolean NOT NULL DEFAULT true;
