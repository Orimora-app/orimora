/** The capabilities a group can be given, in the sections the form shows them in. */
export const CAPABILITY_SECTIONS = [
	{
		labelKey: 'caps_section_documents',
		caps: ['document.create', 'document.delete_any', 'document.archive_any'],
	},
	{
		labelKey: 'caps_section_collections',
		caps: ['collection.create', 'collection.delete_any', 'collection.manage_permissions'],
	},
	{
		labelKey: 'caps_section_tags',
		caps: ['tag.create', 'tag.use', 'tag.manage', 'tag.manage_permissions'],
	},
	{
		labelKey: 'caps_section_templates',
		caps: ['template.create', 'template.update_any', 'template.delete_any'],
	},
	{
		labelKey: 'caps_section_members',
		caps: ['member.invite', 'member.suspend', 'member.manage_groups'],
	},
	{ labelKey: 'caps_section_groups', caps: ['group.manage'] },
	{
		labelKey: 'caps_section_settings',
		caps: [
			'settings.team_edit',
			'settings.required_reading',
			'settings.gamification',
			'settings.maintenance',
			'settings.audit',
			'settings.backup',
			'settings.ai',
		],
	},
	{
		labelKey: 'caps_section_developer',
		caps: ['developer.api_key', 'developer.webhook', 'developer.mcp'],
	},
	{ labelKey: 'caps_section_comments', caps: ['comment.delete_any'] },
	{ labelKey: 'caps_section_publishing', caps: ['publishing.manage'] },
];
