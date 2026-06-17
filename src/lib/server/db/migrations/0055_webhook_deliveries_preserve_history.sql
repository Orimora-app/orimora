-- F-05-002: preserve webhook delivery history when the webhook subscription
-- is hard-deleted.
--
-- Pre-fix: webhook_deliveries.webhook_id was NOT NULL with ON DELETE CASCADE,
-- so deleting a webhook physically removed every delivery log (HTTP status,
-- response body, retry trail, durations). Re-creating a webhook with the
-- same URL was not a recovery — the prior outcomes were already gone.
--
-- Post-fix:
--   1. webhook_deliveries.webhook_id is nullable + ON DELETE SET NULL.
--   2. webhook_deliveries.team_id is added (NOT NULL, ON DELETE CASCADE)
--      so the row stays tenant-scoped even after the parent webhook is gone.
--      Without this column, orphan deliveries could be queried/listed across
--      tenants by anyone with raw DB access.
--   3. webhook_deliveries_team_idx supports team-scoped queries / cleanup.
--
-- team-level DELETE still cascades because the team owns its delivery
-- history just as it owns its webhooks. Only webhook-level DELETE preserves
-- the history.

ALTER TABLE "webhook_deliveries"
	ADD COLUMN IF NOT EXISTS "team_id" uuid;

UPDATE "webhook_deliveries" d
SET "team_id" = w."team_id"
FROM "webhooks" w
WHERE d."webhook_id" = w."id" AND d."team_id" IS NULL;

-- Any pre-existing orphan rows (already-cascaded webhook deletes that left
-- no parent to backfill from) cannot be tenant-scoped retroactively. Delete
-- them rather than carrying NULLs into a NOT NULL column.
DELETE FROM "webhook_deliveries" WHERE "team_id" IS NULL;

ALTER TABLE "webhook_deliveries" ALTER COLUMN "team_id" SET NOT NULL;

ALTER TABLE "webhook_deliveries"
	ADD CONSTRAINT "webhook_deliveries_team_id_teams_id_fk"
	FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS "webhook_deliveries_team_idx"
	ON "webhook_deliveries" ("team_id");

ALTER TABLE "webhook_deliveries" DROP CONSTRAINT IF EXISTS "webhook_deliveries_webhook_id_webhooks_id_fk";

ALTER TABLE "webhook_deliveries" ALTER COLUMN "webhook_id" DROP NOT NULL;

ALTER TABLE "webhook_deliveries"
	ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk"
	FOREIGN KEY ("webhook_id") REFERENCES "webhooks"("id") ON DELETE SET NULL;

COMMENT ON COLUMN "webhook_deliveries"."webhook_id" IS
	'F-05-002: nullable + ON DELETE SET NULL — preserves delivery history when the webhook subscription is hard-deleted. Tenant scope is maintained via team_id.';

COMMENT ON COLUMN "webhook_deliveries"."team_id" IS
	'F-05-002: workspace owning this delivery. Always set on insert from the parent webhook. ON DELETE CASCADE so workspace-level deletes still purge.';
