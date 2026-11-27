<script lang="ts">
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import type { LayoutData } from './$types';
	import * as m from '#lib/paraglide/messages.js';
	import { canClient } from '#lib/utils/can.ts';

	interface Props {
		data: LayoutData;
		children: Snippet;
	}

	let { data, children }: Props = $props();

	const isAdmin = $derived(canClient(data.capabilities, 'settings.team_edit'));
	const canManageGroups = $derived(canClient(data.capabilities, 'group.manage'));
	const canPublishing = $derived(canClient(data.capabilities, 'publishing.manage'));

	interface NavItem {
		href: string;
		label: () => string;
		icon: string;
		adminOnly?: boolean;
		groupManageOnly?: boolean;
		publishingManageOnly?: boolean;
	}

	interface NavGroup {
		title: () => string;
		items: NavItem[];
	}

	const navGroups: NavGroup[] = [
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

	const filteredGroups = $derived(
		navGroups
			.map((g) => ({
				...g,
				items: g.items.filter(
					(i) =>
						(!i.adminOnly || isAdmin) &&
						(!i.groupManageOnly || canManageGroups) &&
						(!i.publishingManageOnly || canPublishing)
				),
			}))
			.filter((g) => g.items.length > 0)
	);

	function isActive(href: string): boolean {
		return page.url.pathname === href || page.url.pathname.startsWith(href + '/');
	}
</script>

<div class="settings-shell">
	<nav class="settings-nav" aria-label={m.settings_nav_aria()}>
		<div class="settings-nav__header">
			<a href="/home" class="settings-nav__back" aria-label={m.settings_nav_back_aria()}>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<polyline points="15 18 9 12 15 6"></polyline>
				</svg>

				{m.settings_nav_back()}
			</a>
		</div>

		{#each filteredGroups as group}
			<div class="settings-nav__group">
				<span class="settings-nav__group-title">{group.title()}</span>
				{#each group.items as item}
					<a
						href={item.href}
						class="settings-nav__item"
						class:active={isActive(item.href)}
						aria-current={isActive(item.href) ? 'page' : undefined}
					>
						{#if item.icon === 'user'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"></path><circle
									cx="12"
									cy="7"
									r="4"
								></circle>
							</svg>
						{:else if item.icon === 'bell'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path
									d="M13.73 21a2 2 0 01-3.46 0"
								></path>
							</svg>
						{:else if item.icon === 'building'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M3 21h18"></path><path d="M5 21V7l8-4v18"></path><path
									d="M19 21V11l-6-4"
								></path><path d="M9 9v.01"></path><path d="M9 12v.01"></path><path
									d="M9 15v.01"
								></path><path d="M9 18v.01"></path>
							</svg>
						{:else if item.icon === 'users'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"></path><circle
									cx="9"
									cy="7"
									r="4"
								></circle><path d="M23 21v-2a4 4 0 00-3-3.87"></path><path
									d="M16 3.13a4 4 0 010 7.75"
								></path>
							</svg>
						{:else if item.icon === 'file'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"
								></path><path d="M14 2v6h6"></path><path d="M16 13H8"></path><path
									d="M16 17H8"
								></path><path d="M10 9H8"></path>
							</svg>
						{:else if item.icon === 'code'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<polyline points="16 18 22 12 16 6"></polyline><polyline
									points="8 6 2 12 8 18"
								></polyline>
							</svg>
						{:else if item.icon === 'trophy'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path d="M6 9H4a2 2 0 01-2-2V5a2 2 0 012-2h2"></path><path
									d="M18 9h2a2 2 0 002-2V5a2 2 0 00-2-2h-2"
								></path><path d="M4 22h16"></path><path
									d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"
								></path><path
									d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"
								></path><path d="M18 2H6v7a6 6 0 1012 0V2z"></path>
							</svg>
						{:else if item.icon === 'gauge'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path d="M12 2a10 10 0 1 0 10 10"></path><path d="M12 6v6l4 2"
								></path><circle cx="18" cy="6" r="3" fill="currentColor"></circle>
							</svg>
						{:else if item.icon === 'shield'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								aria-hidden="true"
							>
								<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
							</svg>
						{:else if item.icon === 'type'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<polyline points="4 7 4 4 20 4 20 7"></polyline><line
									x1="9"
									y1="20"
									x2="15"
									y2="20"
								></line><line x1="12" y1="4" x2="12" y2="20"></line>
							</svg>
						{:else if item.icon === 'palette'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"
								></circle><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"
								></circle><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"
								></circle><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"
								></circle><path
									d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.563-2.512 5.563-5.563C22 6.012 17.5 2 12 2z"
								></path>
							</svg>
						{:else if item.icon === 'sparkles'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"
								></path><path d="M5 3l.9 2.1L8 6l-2.1.9L5 9l-.9-2.1L2 6l2.1-.9z"
								></path><path
									d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"
								></path>
							</svg>
						{:else if item.icon === 'database'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path
									d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"
								></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path>
							</svg>
						{:else if item.icon === 'book-open'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path
									d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"
								></path>
							</svg>
						{:else if item.icon === 'tag'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path
									d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"
								></path><line x1="7" y1="7" x2="7.01" y2="7"></line>
							</svg>
						{:else if item.icon === 'send'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<line x1="22" y1="2" x2="11" y2="13"></line><polygon
									points="22 2 15 22 11 13 2 9 22 2"
								></polygon>
							</svg>
						{:else if item.icon === 'hard-drive'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<line x1="22" y1="12" x2="2" y2="12"></line><path
									d="M5.45 5.11L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.45-6.89A2 2 0 0016.76 4H7.24a2 2 0 00-1.79 1.11z"
								></path><line x1="6" y1="16" x2="6.01" y2="16"></line><line
									x1="10"
									y1="16"
									x2="10.01"
									y2="16"
								></line>
							</svg>
						{:else if item.icon === 'share'}
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M4 12v8a2 2 0 002 2h12a2 2 0 002-2v-8"></path><polyline
									points="16 6 12 2 8 6"
								></polyline><line x1="12" y1="2" x2="12" y2="15"></line>
							</svg>
						{/if}
						{item.label()}
						{#if item.adminOnly}
							<span class="settings-nav__admin-badge">
								{m.settings_nav_admin_badge()}
							</span>
						{/if}
					</a>
				{/each}
			</div>
		{/each}
	</nav>

	<div class="settings-content">
		{@render children()}
	</div>
</div>

<style>
	.settings-shell {
		display: grid;
		grid-template-columns: 1fr;
		min-height: 100dvh;
	}

	@media (min-width: 768px) {
		.settings-shell {
			grid-template-columns: 220px 1fr;
		}
	}

	/* ── Nav ── */
	.settings-nav {
		display: none;
		flex-direction: column;
		padding: var(--space-6) 0 var(--space-6) var(--space-4);
		border-right: 1px solid var(--color-border);
		overflow-y: auto;
	}

	@media (min-width: 768px) {
		.settings-nav {
			display: flex;
		}
	}

	.settings-nav__header {
		padding: 0 var(--space-2) var(--space-4);
	}

	.settings-nav__back {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-2);
		margin-inline: calc(var(--space-2) * -1);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		text-decoration: none;
		transition:
			color var(--transition-fast),
			background var(--transition-fast);

		&:hover {
			color: var(--color-text);
			background: var(--color-bg-secondary);
		}

		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.settings-nav__group {
		padding-bottom: var(--space-4);
	}

	.settings-nav__group-title {
		display: block;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-tertiary);
		padding: 0 var(--space-2) var(--space-2);
	}

	.settings-nav__item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-2);
		min-height: var(--touch-target);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		text-decoration: none;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}

		&.active {
			background: var(--color-accent-subtle);
			color: var(--color-accent);
			font-weight: var(--font-weight-medium);
		}
	}

	.settings-nav__admin-badge {
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		padding: 2px var(--space-2);
		border-radius: var(--radius-sm);
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		color: var(--color-accent);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		margin-left: auto;
	}

	/* ── Mobile: Horizontal tab bar ── */
	@media (max-width: 767px) {
		.settings-shell {
			grid-template-rows: auto 1fr;
		}

		.settings-nav {
			display: flex;
			flex-direction: row;
			overflow-x: auto;
			overflow-y: hidden;
			padding: var(--space-2) var(--space-3);
			gap: var(--space-1);
			border-right: none;
			border-bottom: 1px solid var(--color-border);
			scrollbar-width: none;
			-webkit-overflow-scrolling: touch;
		}

		.settings-nav::-webkit-scrollbar {
			display: none;
		}

		.settings-nav__header {
			display: none;
		}

		.settings-nav__group {
			display: contents;
			padding: 0;
		}

		.settings-nav__group-title {
			display: none;
		}

		.settings-nav__item {
			white-space: nowrap;
			padding: var(--space-2) var(--space-3);
			min-height: var(--touch-target);
			font-size: var(--text-sm);
			border-radius: var(--radius-full);
			flex-shrink: 0;
		}

		.settings-nav__item svg {
			display: none;
		}

		.settings-nav__admin-badge {
			display: none;
		}
	}

	/* ── Content ── */
	.settings-content {
		padding: var(--space-8) var(--space-4);
		padding-bottom: max(var(--space-8), env(safe-area-inset-bottom, 0px));
		overflow-y: auto;
		min-height: 0;
	}

	@media (max-width: 767px) {
		.settings-content {
			padding-left: max(var(--space-4), env(safe-area-inset-left, 0px));
			padding-right: max(var(--space-4), env(safe-area-inset-right, 0px));
		}
	}

	@media (min-width: 768px) {
		.settings-content {
			padding: var(--space-8) max(var(--space-8), calc((100% - 860px) / 2)); /* one centred 860px column */
			padding-bottom: max(var(--space-8), env(safe-area-inset-bottom, 0px));
		}
	}
</style>
