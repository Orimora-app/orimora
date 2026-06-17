-- Extend the group_capabilities CHECK to allow the new `publishing.publish`
-- capability (curated publishing). Migration 0066 hard-coded the allowed list and
-- it must be kept in sync with src/lib/server/policies/capabilities.ts — without
-- this, bootstrapSystemGroups fails to grant publishing.publish to the Editors
-- group (constraint violation → 500). Drop + re-add the full current list.
ALTER TABLE "group_capabilities" DROP CONSTRAINT IF EXISTS "group_capabilities_capability_check";
--> statement-breakpoint
ALTER TABLE "group_capabilities" ADD CONSTRAINT "group_capabilities_capability_check" CHECK ("capability" IN (
	'document.create', 'document.delete_any', 'document.archive_any',
	'collection.create', 'collection.delete_any', 'collection.manage_permissions',
	'tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions',
	'template.create', 'template.update_any', 'template.delete_any',
	'member.invite', 'member.suspend', 'member.manage_groups', 'group.manage',
	'settings.team_edit', 'settings.required_reading', 'settings.gamification',
	'settings.audit', 'settings.backup', 'settings.ai',
	'developer.api_key', 'developer.webhook', 'developer.mcp',
	'comment.delete_any', 'publishing.manage', 'publishing.publish', 'ai.use'
));
