-- F-05-014: constrain group_capabilities.capability to the known CAPABILITIES
-- registry. First remove any stale/invalid rows (e.g. a capability renamed in
-- code without a data migration) — an unknown capability grants nothing, so
-- deleting it is safe and clears the value the constraint would otherwise reject.
-- Keep the IN-list in sync with src/lib/server/policies/capabilities.ts.
DELETE FROM "group_capabilities" WHERE "capability" NOT IN (
	'document.create', 'document.delete_any', 'document.archive_any',
	'collection.create', 'collection.delete_any', 'collection.manage_permissions',
	'tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions',
	'template.create', 'template.update_any', 'template.delete_any',
	'member.invite', 'member.suspend', 'member.manage_groups', 'group.manage',
	'settings.team_edit', 'settings.required_reading', 'settings.gamification',
	'settings.audit', 'settings.backup', 'settings.ai',
	'developer.api_key', 'developer.webhook', 'developer.mcp',
	'comment.delete_any', 'publishing.manage', 'ai.use'
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "group_capabilities" ADD CONSTRAINT "group_capabilities_capability_check" CHECK ("capability" IN (
	'document.create', 'document.delete_any', 'document.archive_any',
	'collection.create', 'collection.delete_any', 'collection.manage_permissions',
	'tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions',
	'template.create', 'template.update_any', 'template.delete_any',
	'member.invite', 'member.suspend', 'member.manage_groups', 'group.manage',
	'settings.team_edit', 'settings.required_reading', 'settings.gamification',
	'settings.audit', 'settings.backup', 'settings.ai',
	'developer.api_key', 'developer.webhook', 'developer.mcp',
	'comment.delete_any', 'publishing.manage', 'ai.use'
));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
