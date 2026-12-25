-- New capability `settings.maintenance`: set the team's maintenance horizon
-- (design audit/2026-12-24-pflegezyklus-kaizen-design.md, "Rechte und Audit").
--
-- Drop + re-add the hard-coded capability CHECK with the new value, keeping it
-- in sync with src/lib/server/policies/capabilities.ts (see 0066/0080/0083/
-- 0085/0087). The regression test capabilities-db-constraint.test.ts enforces
-- that this list matches CAPABILITIES. Admins hold every capability through
-- the system-group bootstrap; no grant is written here.
ALTER TABLE "group_capabilities" DROP CONSTRAINT IF EXISTS "group_capabilities_capability_check";
--> statement-breakpoint
ALTER TABLE "group_capabilities" ADD CONSTRAINT "group_capabilities_capability_check" CHECK ("capability" IN (
	'document.create', 'document.delete_any', 'document.archive_any', 'document.send',
	'collection.create', 'collection.delete_any', 'collection.manage_permissions', 'collection.share',
	'tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions',
	'template.create', 'template.update_any', 'template.delete_any',
	'member.invite', 'member.suspend', 'member.manage_groups', 'group.manage',
	'settings.team_edit', 'settings.required_reading', 'settings.gamification',
	'settings.maintenance', 'settings.audit', 'settings.backup', 'settings.ai',
	'developer.api_key', 'developer.webhook', 'developer.mcp',
	'comment.delete_any', 'publishing.manage', 'ai.use'
));
