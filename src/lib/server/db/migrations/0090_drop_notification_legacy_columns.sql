-- N-1..N-5 (Migration B / contract step). Drops the legacy notification-preference
-- columns now that all app code reads/writes only `channels` (the per-type ×
-- per-channel matrix, added + backfilled in 0089). Safe to run only after the
-- channels-only release (615d90b) is live everywhere — no running code reads
-- these columns anymore. See audit/2026-06-20-notification-redesign.md §11.
ALTER TABLE "notification_preferences" DROP COLUMN IF EXISTS "in_app";
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP COLUMN IF EXISTS "email";
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP COLUMN IF EXISTS "web_push";
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP COLUMN IF EXISTS "muted_types";
