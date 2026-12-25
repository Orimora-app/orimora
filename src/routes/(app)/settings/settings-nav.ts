/** The navigation of the settings area: groups, entries and who sees them. */
import * as m from '#lib/paraglide/messages.js';
import type { Capability } from '#lib/server/policies/capabilities.ts';

export interface NavItem {
	href: string;
	label: () => string;
	icon: string;
	adminOnly?: boolean;
	/** Shown only to someone who holds this capability. */
	capability?: Capability;
	groupManageOnly?: boolean;
	publishingManageOnly?: boolean;
}

export interface NavGroup {
	title: () => string;
	items: NavItem[];
}

export const navGroups: NavGroup[] = [
	{
		title: () => m.settings_nav_group_account(),
		items: [
			{
				href: '/settings/profile',
				label: () => m.settings_nav_profile(),
				icon: 'user',
			},

			{
				href: '/settings/security',
				label: () => m.settings_nav_security(),
				icon: 'shield',
			},
			{
				href: '/settings/notifications',
				label: () => m.settings_nav_notifications(),
				icon: 'bell',
			},
			{
				href: '/settings/account',
				label: () => m.settings_nav_account_data(),
				icon: 'shield',
			},
		],
	},
	{
		title: () => m.settings_nav_group_appearance(),
		items: [
			{
				href: '/settings/theme',
				label: () => m.settings_nav_theme(),
				icon: 'palette',
			},
			{
				href: '/settings/typography',
				label: () => m.settings_nav_typography(),
				icon: 'type',
			},
		],
	},
	{
		title: () => m.settings_nav_group_workspace(),
		items: [
			{
				href: '/settings/team',
				label: () => m.settings_nav_general(),
				icon: 'building',
			},

			{
				href: '/settings/members',
				label: () => m.settings_nav_members(),
				icon: 'users',
			},

			{
				href: '/settings/groups',
				label: () => m.settings_nav_groups(),
				icon: 'shield',
				groupManageOnly: true,
			},
			{
				href: '/settings/templates',
				label: () => m.settings_nav_templates(),
				icon: 'file',
			},
			{ href: '/settings/tags', label: () => m.settings_nav_tags(), icon: 'tag' },
		],
	},
	{
		title: () => m.settings_nav_group_developer(),
		items: [
			{
				href: '/settings/developers',
				label: () => m.settings_nav_api(),
				icon: 'code',
			},

			{
				href: '/settings/ai',
				label: () => m.settings_nav_ai(),
				icon: 'sparkles',
			},

			{
				href: '/settings/send-to',
				label: () => m.settings_nav_send_to(),
				icon: 'send',
				publishingManageOnly: true,
			},
		],
	},
	{
		title: () => m.settings_nav_group_admin(),
		items: [
			{
				href: '/settings/admin/dashboard',
				label: () => m.settings_nav_dashboard(),
				icon: 'gauge',
				adminOnly: true,
			},
			{
				href: '/settings/admin/gamification',
				label: () => m.settings_nav_gamification(),
				icon: 'trophy',
				adminOnly: true,
			},
			{
				href: '/settings/admin/required-reading',
				label: () => m.settings_nav_required_reading(),
				icon: 'book-open',
				adminOnly: true,
			},
			{
				href: '/settings/admin/maintenance',
				label: () => m.settings_nav_maintenance(),
				icon: 'clock',
				capability: 'settings.maintenance',
			},
			{
				href: '/settings/admin/audit',
				label: () => m.settings_nav_audit(),
				icon: 'shield',
				adminOnly: true,
			},
			{
				href: '/settings/admin/audit-export',
				label: () => m.settings_nav_audit_export(),
				icon: 'share',
				adminOnly: true,
			},
			{
				href: '/settings/admin/backups',
				label: () => m.settings_nav_backups(),
				icon: 'database',
				adminOnly: true,
			},
			{
				href: '/settings/admin/storage',
				label: () => m.settings_nav_storage(),
				icon: 'hard-drive',
				adminOnly: true,
			},
			{
				href: '/settings/admin/identity',
				label: () => m.settings_nav_identity(),
				icon: 'shield',
				adminOnly: true,
			},
		],
	},
];
