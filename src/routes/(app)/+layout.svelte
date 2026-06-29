<script lang="ts">
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import type { Snippet } from 'svelte';
	import type { LayoutData } from './$types';
	import { m } from '$lib/paraglide/messages.js';
	import Sidebar from '$lib/components/sidebar/Sidebar.svelte';
	import Toasts from '$lib/components/ui/Toasts.svelte';
	import StreakPill from '$lib/components/gamification/StreakPill.svelte';
	import { theme } from '$lib/stores/theme.svelte';
	import { zen } from '$lib/stores/zen.svelte';
	import { ResizablePanel } from '$lib/stores/resizablePanel.svelte';
	import CommandPalette from '$lib/components/ui/CommandPalette.svelte';
	import CommandHint from '$lib/components/ui/CommandHint.svelte';
	import NotificationBell from '$lib/components/ui/NotificationBell.svelte';
	import { parseTypographyPrefs, typographyPrefsToCSS } from '$lib/types/typography';
	import { canClient } from '$lib/utils/can';

	interface Props {
		data: LayoutData;
		children: Snippet;
	}

	let { data, children }: Props = $props();

	let sidebarOpen = $state(true);
	let drawerOpen = $state(false);
	let isMobile = $state(false);

	// Resizable left sidebar — width + resizing state + persistence via the shared
	// ResizablePanel hook (also used by the right document panel in P2).
	const sidebar = new ResizablePanel({
		storageKey: 'sidebar-width',
		min: 200,
		max: 520,
		initial: 260,
		side: 'left',
	});
	let searchValue = $state('');
	let paletteOpen = $state(false);
	let userMenuOpen = $state(false);
	/** Avoid re-applying server theme on every `invalidate()` when preference is unchanged (e.g. star → collections reload). */
	let lastSyncedThemeKey = $state<string | null>(null);

	const themeToggleTitle = $derived(
		theme.mode === 'system'
			? m.theme_system_title({ effective: theme.effective })
			: theme.mode === 'light'
				? m.theme_light_title()
				: m.theme_dark_title()
	);

	const themeToggleAria = $derived(
		theme.mode === 'system'
			? m.theme_system_aria({ effective: theme.effective })
			: theme.mode === 'light'
				? m.theme_light_aria()
				: m.theme_dark_aria()
	);

	let currentDocumentId = $derived($page.params.id ?? undefined);
	const canWrite = $derived(canClient(data.capabilities ?? [], 'document.create'));
	const canShareFolder = $derived(canClient(data.capabilities ?? [], 'collection.share'));
	const canSend = $derived(canClient(data.capabilities ?? [], 'document.send'));

	onMount(() => {
		const mq = window.matchMedia('(max-width: 767px)');
		isMobile = mq.matches;
		const handler = (e: MediaQueryListEvent) => {
			isMobile = e.matches;
			if (!e.matches) drawerOpen = false;
		};
		mq.addEventListener('change', handler);

		// Restore persisted sidebar width
		sidebar.hydrate();

		return () => mq.removeEventListener('change', handler);
	});

	function startResize(e: PointerEvent) {
		if (isMobile || !sidebarOpen) return;
		sidebar.start(e);
	}

	$effect(() => {
		if (!browser) return;
		// Before sync: load `kb-theme` once; `$effect` runs before `onMount`, so this must not stay in onMount only.
		theme.bootstrapFromStorageOnce();
		const prefs = data.user?.preferences;
		const themeKey =
			prefs && typeof prefs === 'object' && !Array.isArray(prefs)
				? JSON.stringify({
						theme: (prefs as Record<string, unknown>).theme ?? null,
						palette: (prefs as Record<string, unknown>).palette ?? null,
						customBg: (prefs as Record<string, unknown>).customBg ?? null,
						customText: (prefs as Record<string, unknown>).customText ?? null,
					})
				: 'null';
		if (themeKey === lastSyncedThemeKey) return;
		lastSyncedThemeKey = themeKey;
		theme.syncFromServer(prefs);
	});

	$effect(() => {
		const _ = $page.url.pathname;
		drawerOpen = false;
		userMenuOpen = false;
	});

	/** Apply typography CSS custom properties to <html> from user preferences. */
	$effect(() => {
		if (!browser) return;
		const prefs =
			data.user?.preferences &&
			typeof data.user.preferences === 'object' &&
			!Array.isArray(data.user.preferences)
				? (data.user.preferences as Record<string, unknown>)
				: {};
		const typo = parseTypographyPrefs(prefs);
		const cssVars = typographyPrefsToCSS(typo);
		// Apply each var individually so other styles are not touched
		const el = document.documentElement;
		for (const decl of cssVars.split(';')) {
			const trimmed = decl.trim();
			if (!trimmed) continue;
			const idx = trimmed.indexOf(':');
			if (idx < 0) continue;
			const prop = trimmed.slice(0, idx).trim();
			const val = trimmed.slice(idx + 1).trim();
			el.style.setProperty(prop, val);
		}
	});

	$effect(() => {
		if (!browser) return;
		const el = document.documentElement;
		const brandColor = data.teamBranding?.brandColor;
		if (brandColor) {
			el.style.setProperty('--color-accent', brandColor);
			el.style.setProperty(
				'--color-accent-hover',
				`color-mix(in srgb, ${brandColor} 80%, black)`
			);
			el.style.setProperty(
				'--color-accent-subtle',
				`color-mix(in srgb, ${brandColor} 10%, white)`
			);
		} else {
			el.style.removeProperty('--color-accent');
			el.style.removeProperty('--color-accent-hover');
			el.style.removeProperty('--color-accent-subtle');
		}
	});

	// Pre-paint theme vars (typography + team branding) rendered into <svelte:head>
	// during SSR, so the initial HTML already carries them and there is no FOUC
	// before the $effects above re-apply them after hydration (theme-init.js only
	// covers light/dark + palette from localStorage; these come from server data).
	// Values are controlled — font stacks from FONT_PRESET_META, schema-bounded
	// numbers, and a regex-validated hex — so injecting them as CSS text is safe.
	const initialThemeCss = $derived.by(() => {
		const prefs =
			data.user?.preferences &&
			typeof data.user.preferences === 'object' &&
			!Array.isArray(data.user.preferences)
				? (data.user.preferences as Record<string, unknown>)
				: {};
		let css = typographyPrefsToCSS(parseTypographyPrefs(prefs));
		if (css && !css.trimEnd().endsWith(';')) css += ';';
		const brand = data.teamBranding?.brandColor;
		if (brand && /^#[0-9a-fA-F]{6}$/.test(brand)) {
			css +=
				`--color-accent:${brand};` +
				`--color-accent-hover:color-mix(in srgb, ${brand} 80%, black);` +
				`--color-accent-subtle:color-mix(in srgb, ${brand} 10%, white);`;
		}
		return css;
	});

	// Lock body scroll when mobile drawer is open
	$effect(() => {
		if (typeof document === 'undefined') return;
		document.body.style.overflow = isMobile && drawerOpen ? 'hidden' : '';
		return () => {
			document.body.style.overflow = '';
		};
	});

	function toggleSidebar() {
		if (isMobile) {
			drawerOpen = !drawerOpen;
		} else {
			sidebarOpen = !sidebarOpen;
		}
	}

	function closeDrawer() {
		drawerOpen = false;
	}

	function handleSearchSubmit(e: SubmitEvent) {
		e.preventDefault();
		const q = searchValue.trim();
		if (q) goto(`/search?q=${encodeURIComponent(q)}`);
	}

	function handleKeydown(e: KeyboardEvent) {
		// Don't fire shortcuts when typing in inputs/editors
		const target = e.target as HTMLElement;
		const isTyping =
			target.isContentEditable ||
			target.tagName === 'INPUT' ||
			target.tagName === 'TEXTAREA' ||
			target.tagName === 'SELECT';

		if (e.key === 'Escape') {
			if (drawerOpen) {
				closeDrawer();
				return;
			}
			if (paletteOpen) {
				paletteOpen = false;
				return;
			}
			if (zen.active) {
				zen.exit();
				return;
			}
		}

		// Cmd+K / Ctrl+K → command palette (always, even when typing)
		if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
			e.preventDefault();
			paletteOpen = !paletteOpen;
			return;
		}

		if (isTyping) return;

		// / → focus search
		if (e.key === '/') {
			e.preventDefault();
			const searchInput = document.getElementById(
				'topbar-search-input'
			) as HTMLInputElement | null;
			searchInput?.focus();
			searchInput?.select();
			return;
		}

		// n → new document (navigate to home and trigger new doc shortcut)
		if (e.key === 'n' && !e.metaKey && !e.ctrlKey) {
			e.preventDefault();
			goto('/home?new=1');
			return;
		}

		// g h → go home
		if (e.key === 'h' && !e.metaKey && !e.ctrlKey) {
			goto('/home');
			return;
		}

		// g s → go to settings
		if (e.key === 's' && !e.metaKey && !e.ctrlKey) {
			goto('/settings/profile');
			return;
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- SSR-render typography + branding vars into <head> so they apply before the
     first paint (no FOUC). The $effects above re-apply them live after hydration. -->
<svelte:head>
	{#if initialThemeCss}
		{@html `<style>:root{${initialThemeCss}}</style>`}
	{/if}
</svelte:head>

<div
	class="app-shell"
	class:sidebar-collapsed={!isMobile && !sidebarOpen}
	class:zen-mode={zen.active}
	class:is-resizing={sidebar.resizing}
	style="--sidebar-width: {sidebar.width}px"
>
	<!-- Mobile backdrop -->
	{#if isMobile && drawerOpen}
		<div
			class="sidebar-backdrop"
			onclick={closeDrawer}
			role="presentation"
			aria-hidden="true"
		></div>
	{/if}

	<!-- Top bar -->
	<header class="topbar">
		<div class="topbar-left">
			<button
				class="icon-btn sidebar-toggle"
				onclick={toggleSidebar}
				aria-label={drawerOpen ? m.nav_toggle_close() : m.nav_toggle_open()}
				aria-expanded={isMobile ? drawerOpen : sidebarOpen}
			>
				{#if isMobile && drawerOpen}
					<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<line
							x1="3"
							y1="3"
							x2="13"
							y2="13"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
						/>
						<line
							x1="13"
							y1="3"
							x2="3"
							y2="13"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
						/>
					</svg>
				{:else}
					<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<rect x="2" y="4" width="12" height="1.5" rx="0.75" fill="currentColor" />
						<rect x="2" y="7.25" width="8" height="1.5" rx="0.75" fill="currentColor" />
						<rect
							x="2"
							y="10.5"
							width="10"
							height="1.5"
							rx="0.75"
							fill="currentColor"
						/>
					</svg>
				{/if}
			</button>

			<a href="/home" class="wordmark" aria-label={m.nav_go_home()}>
				{#if data.teamBranding?.logoUrl}
					<img
						src={data.teamBranding.logoUrl}
						alt=""
						class="wordmark-logo"
						width="20"
						height="20"
					/>
				{:else}
					<svg width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true">
						<rect width="32" height="32" rx="8" fill="var(--color-accent)" />
						<path
							d="M8 10h16M8 16h10M8 22h13"
							stroke="white"
							stroke-width="2.5"
							stroke-linecap="round"
						/>
					</svg>
				{/if}
				<span class="wordmark-text">Orimora</span>
			</a>
		</div>

		<form class="topbar-search" onsubmit={handleSearchSubmit} role="search">
			<label class="sr-only" for="topbar-search-input">{m.nav_search_label()}</label>
			<svg
				class="search-icon"
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<circle cx="11" cy="11" r="8" />
				<line x1="21" y1="21" x2="16.65" y2="16.65" />
			</svg>
			<input
				id="topbar-search-input"
				type="search"
				placeholder={m.nav_search_placeholder()}
				bind:value={searchValue}
				class="search-input"
				autocomplete="off"
			/>
		</form>

		<nav class="topbar-right" aria-label={m.nav_account_menu()}>
			<!-- Persistent gamification pill (cross-viewport, mobile-visible);
			     tap → /home#achievements (XP / streak / badges). -->
			{#if data.gamificationActive}
				<StreakPill xp={data.xp ?? 0} streak={data.streak ?? 0} />
			{/if}

			<!-- Visible affordance for the existing Cmd+K command palette
			     (desktop only). The palette is mounted at the bottom of
			     this layout; the hint just toggles `paletteOpen`. -->
			<CommandHint onclick={() => (paletteOpen = true)} />

			<!-- Notification bell -->
			<NotificationBell unreadCount={data.unreadNotifications ?? 0} />

			<!-- Theme: cycle system → light → dark -->
			<button
				class="icon-btn theme-toggle"
				onclick={() => theme.cycle()}
				aria-label={themeToggleAria}
				title={themeToggleTitle}
			>
				{#if theme.mode === 'system'}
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
						<rect x="2" y="4" width="20" height="12" rx="2" />
						<line x1="8" y1="20" x2="16" y2="20" />
						<line x1="12" y1="16" x2="12" y2="20" />
					</svg>
				{:else if theme.mode === 'light'}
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
						<circle cx="12" cy="12" r="5" />
						<line x1="12" y1="1" x2="12" y2="3" /><line
							x1="12"
							y1="21"
							x2="12"
							y2="23"
						/>
						<line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line
							x1="18.36"
							y1="18.36"
							x2="19.78"
							y2="19.78"
						/>
						<line x1="1" y1="12" x2="3" y2="12" /><line
							x1="21"
							y1="12"
							x2="23"
							y2="12"
						/>
						<line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line
							x1="18.36"
							y1="5.64"
							x2="19.78"
							y2="4.22"
						/>
					</svg>
				{:else}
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
						<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
					</svg>
				{/if}
			</button>

			<div class="user-menu">
				<button
					class="avatar-btn"
					aria-label={m.nav_account_menu()}
					aria-expanded={userMenuOpen}
					aria-haspopup="true"
					onclick={() => (userMenuOpen = !userMenuOpen)}
				>
					<span class="avatar" aria-hidden="true">
						{data.user.name
							? data.user.name[0]?.toUpperCase()
							: data.user.email[0]?.toUpperCase()}
					</span>
				</button>

				{#if userMenuOpen}
					<div
						class="user-menu__backdrop"
						onclick={() => (userMenuOpen = false)}
						onkeydown={(e) => {
							if (e.key === 'Escape') userMenuOpen = false;
						}}
						role="presentation"
						aria-hidden="true"
					></div>
					<div class="user-menu__dropdown" role="menu">
						<div class="user-menu__header">
							<span class="user-menu__name"
								>{data.user.name || m.nav_unnamed_user()}</span
							>
							<span class="user-menu__email">{data.user.email}</span>
						</div>
						<div class="user-menu__divider"></div>
						<a
							href="/settings/profile"
							class="user-menu__item"
							role="menuitem"
							onclick={() => (userMenuOpen = false)}
						>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								aria-hidden="true"
								><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" /><circle
									cx="12"
									cy="7"
									r="4"
								/></svg
							>
							{m.nav_profile_settings()}
						</a>
						<button
							class="user-menu__item"
							role="menuitem"
							type="button"
							onclick={() => {
								userMenuOpen = false;
								paletteOpen = true;
							}}
						>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								aria-hidden="true"
								><polyline points="16 18 22 12 16 6" /><polyline
									points="8 6 2 12 8 18"
								/></svg
							>
							{m.nav_keyboard_shortcuts()}
							<kbd class="user-menu__kbd">⌘K</kbd>
						</button>
						<div class="user-menu__divider"></div>
						<form method="POST" action="/logout">
							<button
								type="submit"
								class="user-menu__item user-menu__item--danger"
								role="menuitem"
							>
								<svg
									width="16"
									height="16"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="1.75"
									aria-hidden="true"
									><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" /><polyline
										points="16 17 21 12 16 7"
									/><line x1="21" y1="12" x2="9" y2="12" /></svg
								>
								{m.nav_sign_out()}
							</button>
						</form>
					</div>
				{/if}
			</div>
		</nav>
	</header>

	<!-- Sidebar -->
	<aside
		class="sidebar"
		class:drawer={isMobile}
		class:drawer-open={isMobile && drawerOpen}
		aria-label="Navigation"
		aria-hidden={isMobile && !drawerOpen ? true : undefined}
		data-testid="app-sidebar"
	>
		{#if !isMobile && sidebarOpen}
			<div
				class="sidebar-resize-handle"
				onpointerdown={startResize}
				aria-hidden="true"
				title="Drag to resize sidebar"
			></div>
		{/if}
		<nav class="sidebar-nav" aria-label="Quick navigation">
			<a
				href="/home"
				class="nav-item"
				aria-current={$page.url.pathname === '/home' ? 'page' : undefined}
				onclick={closeDrawer}
			>
				<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M2 6.5L8 2l6 4.5V14H10v-3H6v3H2V6.5z"
						stroke="currentColor"
						stroke-width="1.25"
						stroke-linejoin="round"
					/>
				</svg>
				{m.nav_home()}
			</a>
		</nav>

		<div class="sidebar-main">
			<Sidebar
				collections={data.collections ?? []}
				tags={data.tags ?? []}
				stars={data.stars ?? []}
				pins={data.pins ?? []}
				templates={data.documentTemplates?.map((t) => ({
					id: t.id,
					name: t.name,
					emoji: t.emoji ?? null,
				})) ?? []}
				{currentDocumentId}
				{canWrite}
				{canShareFolder}
				{canSend}
				collapsed={!isMobile && !sidebarOpen}
			/>
		</div>

		<nav class="sidebar-nav sidebar-nav--secondary" aria-label="Library">
			<a
				href="/trash"
				class="nav-item"
				aria-current={$page.url.pathname === '/trash' ? 'page' : undefined}
				onclick={closeDrawer}
			>
				<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<polyline
						points="2 4 3.5 4 14 4"
						stroke="currentColor"
						stroke-width="1.25"
						stroke-linecap="round"
					/>
					<path
						d="M12.5 4L11.75 13a1 1 0 0 1-1 .93H5.25a1 1 0 0 1-1-.93L3.5 4"
						stroke="currentColor"
						stroke-width="1.25"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
					<path
						d="M6 4V2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5V4"
						stroke="currentColor"
						stroke-width="1.25"
					/>
				</svg>
				{m.nav_trash()}
			</a>
		</nav>

		<!-- Gamification (XP/streak/level + leaderboard) is consolidated into the
		     topbar pill → /home#achievements; nothing gamification-related lives in
		     the sidebar anymore. -->

		{#if data.storageStatus && (data.storageStatus.team.state === 'warn' || data.storageStatus.team.state === 'over')}
			{@const storageHref = canClient(data.capabilities, 'settings.team_edit')
				? '/settings/admin/storage'
				: '/settings/profile'}
			<div class="sidebar-quota-badge sidebar-quota-badge--{data.storageStatus.team.state}">
				<a href={storageHref} onclick={closeDrawer} class="sidebar-quota-badge__inner">
					<svg
						width="12"
						height="12"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<line x1="22" y1="12" x2="2" y2="12" /><path
							d="M5.45 5.11L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.45-6.89A2 2 0 0016.76 4H7.24a2 2 0 00-1.79 1.11z"
						/><line x1="6" y1="16" x2="6.01" y2="16" /><line
							x1="10"
							y1="16"
							x2="10.01"
							y2="16"
						/>
					</svg>
					<div class="sidebar-quota-badge__text">
						<span class="sidebar-quota-badge__label">{m.nav_storage_label()}</span>
						<span class="sidebar-quota-badge__value">
							{data.storageStatus.team.usedFormatted} / {data.storageStatus.team
								.quotaFormatted}
						</span>
					</div>
					<div
						class="sidebar-quota-badge__bar"
						aria-label="{data.storageStatus.team.percent}%"
						role="progressbar"
						aria-valuenow={data.storageStatus.team.percent}
						aria-valuemin={0}
						aria-valuemax={100}
					>
						<div
							class="sidebar-quota-badge__fill"
							style="width: {Math.min(data.storageStatus.team.percent, 100)}%"
						></div>
					</div>
				</a>
			</div>
		{/if}
	</aside>

	<!-- Main content -->
	<main class="main-content" id="main-content" tabindex="-1">
		{@render children()}
	</main>
</div>

<Toasts />

<CommandPalette
	open={paletteOpen}
	collections={data.collections?.map((c) => ({ id: c.id, name: c.name, icon: c.icon })) ?? []}
	tags={data.tags?.map((t) => ({ id: t.id, name: t.name, color: t.color ?? null })) ?? []}
	templates={data.documentTemplates ?? []}
	{canWrite}
	newDocumentCollectionId={data.newDocumentCollectionId ?? null}
	onclose={() => (paletteOpen = false)}
/>

<style>
	/* ── App shell ─────────────────────────────────────────────────────── */

	.app-shell {
		display: grid;
		/* Mobile-first: single column */
		grid-template-columns: 1fr;
		grid-template-rows: var(--topbar-height) 1fr;
		height: 100dvh;
		overflow: hidden;
		/* For `position:fixed` UI (e.g. editor word count) so it aligns with main column, not over sidebar */
		--editor-fixed-inset-left: 0;
	}

	@media (min-width: 768px) {
		.app-shell {
			grid-template-columns: var(--sidebar-width) 1fr;
			transition: grid-template-columns var(--transition-slow);
			--editor-fixed-inset-left: var(--sidebar-width);
		}

		.app-shell.sidebar-collapsed {
			grid-template-columns: 0 1fr;
			--editor-fixed-inset-left: 0;
		}
	}

	/* ── Topbar ─────────────────────────────────────────────────────────── */

	.topbar {
		grid-column: 1 / -1;
		grid-row: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: 0 var(--space-4);
		padding-left: max(var(--space-4), env(safe-area-inset-left));
		padding-right: max(var(--space-4), env(safe-area-inset-right));
		border-bottom: 1px solid var(--color-border);
		background: var(--color-surface);
		z-index: var(--z-sticky);
	}

	.topbar-left {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-shrink: 0;
	}

	.topbar-right {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		flex-shrink: 0;
	}

	/* ── Search ─────────────────────────────────────────────────────────── */

	.topbar-search {
		position: relative;
		display: flex;
		align-items: center;
		flex: 1;
		max-width: 320px;
	}

	.search-icon {
		position: absolute;
		left: var(--space-2);
		color: var(--color-text-tertiary);
		pointer-events: none;
	}

	.search-input {
		height: 32px;
		width: 100%;
		padding: 0 var(--space-3) 0 28px;
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		color: var(--color-text);
		transition: border-color var(--transition-fast);

		&::placeholder {
			color: var(--color-text-tertiary);
		}

		&:focus {
			outline: none;
			border-color: var(--color-accent);
		}

		&::-webkit-search-cancel-button {
			-webkit-appearance: none;
		}
	}

	/* Hide search label text on very small screens */
	@media (max-width: 479px) {
		.topbar-search {
			max-width: 140px;
		}
	}

	/* ── Icon buttons ───────────────────────────────────────────────────── */

	.icon-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		width: 36px;
		height: 36px;
		border: none;
		background: transparent;
		color: var(--color-text-secondary);
		border-radius: var(--radius-md);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);

		&:hover {
			background: var(--color-bg-overlay);
			color: var(--color-text);
		}
	}

	/* ── Wordmark ───────────────────────────────────────────────────────── */

	.wordmark {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-weight: var(--font-weight-semibold);
		font-size: var(--text-sm);
		color: var(--color-text);
		text-decoration: none;
		white-space: nowrap;
	}

	.wordmark-text {
		display: none;
	}

	.wordmark-logo {
		width: 20px;
		height: 20px;
		border-radius: 4px;
		object-fit: contain;
	}

	@media (min-width: 480px) {
		.wordmark-text {
			display: inline;
		}
	}

	/* ── User menu ──────────────────────────────────────────────────────── */

	.user-menu {
		position: relative;
		display: flex;
		align-items: center;
	}

	.avatar-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		border-radius: var(--radius-full);
		padding: var(--space-2);
		border: none;
		background: transparent;
		cursor: pointer;
	}

	.avatar {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: var(--radius-full);
		background: var(--color-accent);
		color: white;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		flex-shrink: 0;
		transition: box-shadow var(--transition-fast);
	}

	.avatar-btn:hover .avatar,
	.avatar-btn[aria-expanded='true'] .avatar {
		box-shadow:
			0 0 0 2px var(--color-bg),
			0 0 0 4px var(--color-accent);
	}

	.user-menu__backdrop {
		position: fixed;
		inset: 0;
		z-index: var(--z-dropdown, 50);
	}

	.user-menu__dropdown {
		position: absolute;
		top: 100%;
		right: 0;
		z-index: calc(var(--z-dropdown, 50) + 1);
		min-width: 220px;
		margin-top: var(--space-1);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg, 10px);
		box-shadow: var(--shadow-lg, 0 10px 25px rgba(0, 0, 0, 0.12));
		padding: var(--space-2) 0;
		animation: dropdown-in 0.12s ease-out;
	}

	@keyframes dropdown-in {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.user-menu__header {
		padding: var(--space-2) var(--space-3) var(--space-1);
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.user-menu__name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.user-menu__email {
		font-size: 12px;
		color: var(--color-text-tertiary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.user-menu__divider {
		height: 1px;
		background: var(--color-border);
		margin: var(--space-2) 0;
	}

	.user-menu__item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		width: 100%;
		padding: var(--space-2) var(--space-3);
		min-height: 36px;
		border: none;
		background: transparent;
		font-size: var(--text-sm);
		font-family: inherit;
		color: var(--color-text-secondary);
		text-decoration: none;
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
		text-align: left;

		&:hover {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}
	}

	.user-menu__item--danger {
		color: var(--color-danger, #ef4444);

		&:hover {
			background: color-mix(in srgb, var(--color-danger, #ef4444) 8%, transparent);
			color: var(--color-danger, #ef4444);
		}
	}

	.user-menu__kbd {
		margin-left: auto;
		font-size: 11px;
		padding: 1px 5px;
		border-radius: 3px;
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		color: var(--color-text-tertiary);
		font-family: inherit;
	}

	/* ── Sidebar ────────────────────────────────────────────────────────── */

	/* Prevent text selection while dragging the sidebar resize handle.
	   Cursor + user-select are also enforced via document.body.style in
	   startResize() so this is a belt-and-braces visual hint.

	   IMPORTANT: do NOT add `:global(.is-resizing *) { pointer-events: none }`
	   here. It looks like a "safety" rule but is in fact a footgun: any code
	   path where `isResizing` ends up stuck on `true` (pointerup swallowed by
	   another capturer such as Pragmatic-DnD or auto-scroll, pointercancel,
	   tab visibility change, window blur mid-drag) leaves the entire app
	   click-dead until a full reload — the editor stops accepting clicks,
	   menus stop closing, the sidebar tree stops responding, etc. The native
	   pointer-capture installed by `startResize()` (and Pragmatic-DnD's own
	   capture) is enough to keep the drag exclusive without globally
	   disabling pointer events. */
	:global(.is-resizing) {
		cursor: col-resize !important;
		user-select: none !important;
	}

	.sidebar {
		display: flex;
		flex-direction: column;
		background: var(--color-sidebar-bg);
		border-right: 1px solid var(--color-border);
		overflow: hidden;
		min-height: 0;
		position: relative;
	}

	.sidebar-resize-handle {
		position: absolute;
		top: 0;
		right: -3px;
		bottom: 0;
		width: 6px;
		cursor: col-resize;
		z-index: 20;
		transition: background 0.15s;
	}

	.sidebar-resize-handle::after {
		content: '';
		position: absolute;
		top: 0;
		left: 50%;
		bottom: 0;
		width: 2px;
		transform: translateX(-50%);
		background: transparent;
		border-radius: 1px;
		transition: background 0.15s;
	}

	.sidebar-resize-handle:hover::after {
		background: var(--color-accent, #0069db);
		opacity: 0.5;
	}

	/* Desktop: sidebar in grid */
	@media (min-width: 768px) {
		.sidebar {
			grid-column: 1;
			grid-row: 2;
		}
	}

	/* Mobile: sidebar as fixed drawer */
	.sidebar.drawer {
		position: fixed;
		top: 0;
		left: 0;
		bottom: 0;
		width: min(var(--sidebar-width), 85vw);
		z-index: var(--z-sidebar);
		transform: translateX(-100%);
		transition: transform var(--transition-slow);
		box-shadow: var(--shadow-lg);
		padding-top: env(safe-area-inset-top);
		padding-bottom: env(safe-area-inset-bottom);
		/* Not in grid flow on mobile */
		grid-column: unset;
		grid-row: unset;
	}

	.sidebar.drawer.drawer-open {
		transform: translateX(0);
	}

	/* ── Backdrop ───────────────────────────────────────────────────────── */

	.sidebar-backdrop {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.45);
		z-index: calc(var(--z-sidebar) - 1);
		backdrop-filter: blur(1px);
		-webkit-backdrop-filter: blur(1px);
	}

	/* ── Sidebar internals ──────────────────────────────────────────────── */

	.sidebar-nav {
		flex-shrink: 0;
		/* --space-2 keeps this header the same 60px band as the right doc-panel
		   header (8px + a 44px touch target), so the two column heads share a
		   height even though Idea C drops the dividers. */
		padding: var(--space-2);
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		/* Idea C (seamless top): no divider — flat beige sidebar, no competing line. */
	}

	.sidebar-nav--secondary {
		border-bottom: none;
		border-top: 1px solid var(--color-border);
		padding-top: var(--space-2);
		padding-bottom: var(--space-2);
		margin-top: auto;
	}

	/* On mobile drawer: nav has extra top padding to clear safe area */
	.drawer .sidebar-nav:not(.sidebar-nav--secondary) {
		padding-top: calc(var(--space-3) + env(safe-area-inset-top));
	}

	.sidebar-main {
		flex: 1;
		min-height: 0;
		overflow: hidden;
	}

	/* ── Storage quota badge (warn/over only) ──────────────────────────── */
	.sidebar-quota-badge {
		flex-shrink: 0;
		border-top: 1px solid var(--color-border);
		padding: var(--space-2) var(--space-2) var(--space-2);
		padding-bottom: max(var(--space-2), env(safe-area-inset-bottom, 0px));
	}

	.sidebar-quota-badge__inner {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-2) var(--space-2);
		border-radius: var(--radius-md);
		text-decoration: none;
		transition: background var(--transition-fast);
		color: inherit;

		&:hover {
			background: var(--color-bg-secondary);
		}
		&:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: 2px;
		}
	}

	.sidebar-quota-badge__text {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.sidebar-quota-badge__label {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		font-size: 11px;
		font-weight: var(--font-weight-medium);
	}

	.sidebar-quota-badge__value {
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-secondary);
	}

	.sidebar-quota-badge__bar {
		height: 4px;
		border-radius: 2px;
		background: var(--color-border);
		overflow: hidden;
	}

	.sidebar-quota-badge__fill {
		height: 100%;
		border-radius: 2px;
		transition: width var(--transition-slow);
	}

	.sidebar-quota-badge--warn .sidebar-quota-badge__label {
		color: var(--color-warning, #f59e0b);
	}
	.sidebar-quota-badge--warn .sidebar-quota-badge__fill {
		background: var(--color-warning, #f59e0b);
	}

	.sidebar-quota-badge--over .sidebar-quota-badge__label {
		color: var(--color-danger);
	}
	.sidebar-quota-badge--over .sidebar-quota-badge__fill {
		background: var(--color-danger);
	}

	/* ── Nav items ──────────────────────────────────────────────────────── */

	.nav-item {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		min-height: 44px;
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		color: var(--color-sidebar-text);
		text-decoration: none;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
		white-space: nowrap;

		&:hover {
			background: var(--color-sidebar-item-hover);
			text-decoration: none;
		}

		&[aria-current='page'] {
			background: var(--color-sidebar-item-active);
			font-weight: var(--font-weight-medium);
		}
	}

	/* ── Main content ───────────────────────────────────────────────────── */

	.main-content {
		/* Mobile: full width */
		grid-column: 1;
		grid-row: 2;
		overflow-y: auto;
		overflow-x: hidden;
		min-height: 0;
		background: var(--color-bg);
	}

	@media (min-width: 768px) {
		.main-content {
			grid-column: 2;
		}
	}

	/* ── Zen mode ──────────────────────────────────────────────────────── */

	.app-shell.zen-mode {
		grid-template-columns: 1fr;
		grid-template-rows: 1fr;
	}

	.app-shell.zen-mode .topbar {
		display: none;
	}

	.app-shell.zen-mode .sidebar {
		display: none;
	}

	.app-shell.zen-mode .main-content {
		grid-column: 1;
		grid-row: 1;
	}

	/* ── Utilities ──────────────────────────────────────────────────────── */

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border-width: 0;
	}
</style>
