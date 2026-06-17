-- Curated-publishing teardown (stage 4): retire the `publishing.publish`
-- capability. The curated per-document "publish to channel" action is gone;
-- outbound delivery now flows through folder git-mirror connections and the
-- "Senden an" push endpoints, both gated by `publishing.manage` / `document.send`.
--
-- Two steps, both required:
--   1. DELETE existing publishing.publish grants — otherwise the rewritten
--      CHECK (which no longer lists it) would reject the table on ADD (23514).
--   2. Drop + re-add the hard-coded capability CHECK without publishing.publish,
--      keeping it in sync with src/lib/server/policies/capabilities.ts (see
--      0066/0080/0083/0085). The regression test capabilities-db-constraint.test.ts
--      enforces that this list matches CAPABILITIES.
DELETE FROM "group_capabilities" WHERE "capability" = 'publishing.publish';
--> statement-breakpoint
ALTER TABLE "group_capabilities" DROP CONSTRAINT IF EXISTS "group_capabilities_capability_check";
--> statement-breakpoint
ALTER TABLE "group_capabilities" ADD CONSTRAINT "group_capabilities_capability_check" CHECK ("capability" IN (
	'document.create', 'document.delete_any', 'document.archive_any', 'document.send',
	'collection.create', 'collection.delete_any', 'collection.manage_permissions', 'collection.share',
	'tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions',
	'template.create', 'template.update_any', 'template.delete_any',
	'member.invite', 'member.suspend', 'member.manage_groups', 'group.manage',
	'settings.team_edit', 'settings.required_reading', 'settings.gamification',
	'settings.audit', 'settings.backup', 'settings.ai',
	'developer.api_key', 'developer.webhook', 'developer.mcp',
	'comment.delete_any', 'publishing.manage', 'ai.use'
));
