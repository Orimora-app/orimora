-- Curated-publishing teardown (stage 5): drop the channel storage. Stages 1-4
-- removed all code, routes, queues, audit verbs, i18n and the publishing.publish
-- capability; these four tables + five enums are the last artifacts. Outbound
-- delivery now lives entirely on the surviving neutral primitives (folder
-- git-mirror connections + git_mirror_deliveries, "Senden an" push endpoints +
-- push_deliveries). See backlog/design-curated-teardown.md.
--
-- Irreversible data loss: a DB backup is taken before deploying this migration
-- (operator runbook). Drop children before parents; IF EXISTS keeps it safe to
-- re-run.
DROP TABLE IF EXISTS "channel_publications" CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS "publishing_deliveries" CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS "publishing_channel_tokens" CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS "publishing_channels" CASCADE;
--> statement-breakpoint
DROP TYPE IF EXISTS "channel_publication_status";
--> statement-breakpoint
DROP TYPE IF EXISTS "publishing_delivery_status";
--> statement-breakpoint
DROP TYPE IF EXISTS "publishing_channel_transport_type";
--> statement-breakpoint
DROP TYPE IF EXISTS "publishing_channel_format";
--> statement-breakpoint
DROP TYPE IF EXISTS "publishing_channel_scope_type";
