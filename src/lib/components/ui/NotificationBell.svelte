<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { navigateToNotification } from '#lib/utils/notification-navigation.ts';

	interface NotificationRow {
		id: string;
		type: string;
		entityId: string | null;
		entityType: string | null;
		actorId: string | null;
		body: string;
		url: string | null;
		read: boolean;
		createdAt: string;
	}

	interface Props {
		unreadCount?: number;
	}

	let { unreadCount = 0 }: Props = $props();

	let open = $state(false);
	let loading = $state(false);
	let notifications = $state<NotificationRow[]>([]);
	let wrapperEl = $state<HTMLDivElement | null>(null);

	const localUnread = $derived(notifications.filter((n) => !n.read).length);
	const badgeCount = $derived(notifications.length > 0 ? localUnread : unreadCount);
	const hasUnread = $derived(badgeCount > 0);

	$effect(() => {
		if (!open) return;

		// F-10-003: abort the in-flight request when the panel closes (instead of a
		// `cancelled` flag that merely ignored the response) so a stale fetch can't
		// race a fresh one, and refresh when the tab regains focus so a panel left
		// open in a background tab doesn't keep showing outdated notifications.
		const controller = new AbortController();

		async function load() {
			loading = true;
			try {
				const res = await fetch('/api/notifications.list', { signal: controller.signal });
				const payload = (await res.json()) as
					| {
							ok: true;
							data: {
								notifications: NotificationRow[];
								unreadCount: number;
								hasMore: boolean;
							};
					  }
					| { ok: false; error: string };
				if (res.ok && payload.ok) {
					notifications = (payload.data.notifications ?? []).map((n) => ({ ...n }));
				}
			} catch {
				// AbortError (panel closed) or a network error — keep the current state.
			} finally {
				// Don't touch state once aborted; the effect has been torn down.
				if (!controller.signal.aborted) loading = false;
			}
		}

		void load();

		function onVisibilityChange() {
			if (document.visibilityState === 'visible' && !loading) void load();
		}
		document.addEventListener('visibilitychange', onVisibilityChange);

		return () => {
			controller.abort();
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	});

	$effect(() => {
		if (!open) return;

		function handleOutsideClick(e: MouseEvent) {
			if (wrapperEl && !wrapperEl.contains(e.target as Node)) {
				open = false;
			}
		}

		function handleKeydown(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				open = false;
			}
		}

		document.addEventListener('mousedown', handleOutsideClick, true);
		document.addEventListener('keydown', handleKeydown);

		return () => {
			document.removeEventListener('mousedown', handleOutsideClick, true);
			document.removeEventListener('keydown', handleKeydown);
		};
	});

	function toggle() {
		open = !open;
	}

	async function markRead(notification: NotificationRow) {
		if (!notification.read) {
			// Spread all items — changed and unchanged — to ensure plain objects,
			// avoiding proxy-of-proxy equality mismatch in Svelte 5.
			notifications = notifications.map((n) =>
				n.id === notification.id ? { ...n, read: true } : { ...n }
			);

			try {
				await fetch('/api/notifications.markRead', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ id: notification.id }),
				});
			} catch {
				// optimistic update already applied; silent failure acceptable
			}
		}

		// ALWAYS close the dropdown, even without a URL – otherwise the click behaves like a no-op.
		open = false;

		if (notification.url) {
			await navigateToNotification(notification.url);
		}
	}

	async function markAllRead() {
		notifications = notifications.map((n) => ({ ...n, read: true }));

		try {
			await fetch('/api/notifications.markAllRead', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
			});
		} catch {
			// optimistic update already applied; silent failure acceptable
		}
	}

	/**
	 * Returns a human-readable relative timestamp without external dependencies.
	 */
	function relativeTime(iso: string): string {
		const diffMs = Date.now() - new Date(iso).getTime();
		const secs = Math.floor(diffMs / 1_000);
		if (secs < 60) return m.notification_just_now();
		const mins = Math.floor(secs / 60);
		if (mins < 60) return m.notification_minutes_ago({ count: mins });
		const hours = Math.floor(mins / 60);
		if (hours < 24) return m.notification_hours_ago({ count: hours });
		const days = Math.floor(hours / 24);
		return m.notification_days_ago({ count: days });
	}
</script>

<div class="bell-wrapper" bind:this={wrapperEl}>
	<button
		type="button"
		class="bell-btn"
		class:has-unread={hasUnread}
		aria-label={hasUnread
			? m.notification_aria_unread({ count: badgeCount })
			: m.notification_aria()}
		aria-expanded={open}
		aria-haspopup="dialog"
		onclick={toggle}
	>
		<svg
			class="bell-icon"
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
			<path d="M13.73 21a2 2 0 0 1-3.46 0" />
		</svg>

		{#if badgeCount > 0}
			<span class="badge" aria-hidden="true">
				{badgeCount > 99 ? '99+' : badgeCount}
			</span>
		{/if}
	</button>

	{#if open}
		<div class="panel" role="dialog" aria-label={m.notification_aria()} aria-modal="false">
			<div class="panel-header">
				<span class="panel-title">{m.notification_title()}</span>
				{#if hasUnread}
					<button type="button" class="mark-all-btn" onclick={() => void markAllRead()}>
						{m.notification_mark_all_read()}
					</button>
				{/if}
			</div>

			<div class="panel-body">
				{#if loading}
					<div class="loading-state" aria-live="polite" aria-busy="true">
						<span class="spinner" aria-hidden="true"></span>
						<span class="sr-only">{m.notification_loading()}</span>
					</div>
				{:else if notifications.length === 0}
					<div class="empty-state" aria-live="polite">
						<svg
							width="32"
							height="32"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
							class="empty-icon"
						>
							<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
							<path d="M13.73 21a2 2 0 0 1-3.46 0" />
						</svg>
						<p>{m.notification_empty()}</p>
					</div>
				{:else}
					<ul class="notification-list">
						{#each notifications as notification (notification.id)}
							<li class="notification-item">
								<button
									type="button"
									class="notification-row"
									class:unread={!notification.read}
									onclick={() => void markRead(notification)}
								>
									{#if !notification.read}
										<span
											class="unread-dot"
											aria-label={m.notification_unread_aria()}
										></span>
									{/if}
									<div class="notification-content">
										<p class="notification-body">{notification.body}</p>
										<time
											class="notification-time"
											datetime={notification.createdAt}
											title={new Date(
												notification.createdAt
											).toLocaleString()}
										>
											{relativeTime(notification.createdAt)}
										</time>
									</div>
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="panel-footer">
				<a href="/notifications" class="see-all-link" onclick={() => (open = false)}>
					{m.notification_see_all()}
				</a>
			</div>
		</div>
	{/if}
</div>

<style>
	.bell-wrapper {
		position: relative;
		display: inline-flex;
	}

	.bell-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--touch-target);
		height: var(--touch-target);
		padding: 0;
		border: none;
		border-radius: var(--radius-md, 8px);
		background: transparent;
		color: var(--c-text, var(--color-text, #1a1a1a));
		cursor: pointer;
		transition:
			background 0.12s ease,
			color 0.12s ease;
		flex-shrink: 0;
	}

	.bell-btn:hover {
		background: var(--c-bg-subtle, var(--color-bg-secondary, #f8f9fa));
	}

	.bell-btn:focus-visible {
		outline: 2px solid var(--c-accent, var(--color-accent, #0069db));
		outline-offset: 2px;
	}

	.bell-btn.has-unread {
		color: var(--c-accent, var(--color-accent, #0069db));
	}

	.bell-icon {
		display: block;
		flex-shrink: 0;
	}

	.badge {
		position: absolute;
		top: 3px;
		right: 3px;
		min-width: 16px;
		height: 16px;
		padding: 0 4px;
		border-radius: 9999px;
		background: var(--c-accent, var(--color-accent, #0069db));
		color: #fff;
		font-size: 10px;
		font-weight: 600;
		line-height: 16px;
		text-align: center;
		white-space: nowrap;
		pointer-events: none;
	}

	/* Panel */
	.panel {
		position: absolute;
		top: calc(100% + 6px);
		right: 0;
		z-index: var(--z-dropdown, 50);
		width: min(360px, calc(100vw - 16px));
		border: 1px solid var(--c-border, var(--color-border, #e8ebed));
		border-radius: var(--radius-md, 8px);
		background: var(--c-bg, var(--color-surface, #fff));
		box-shadow: var(--shadow-md, 0 4px 12px rgba(0, 0, 0, 0.08), 0 2px 4px rgba(0, 0, 0, 0.04));
		overflow: hidden;
		animation: panel-in 0.12s ease;
	}

	/* Mobile: the bell button is NOT at the right edge of the viewport
	   (theme toggle + avatar follow it). With `position: absolute; right: 0`
	   relative to the wrapper, the 360px panel can extend off the left of the
	   viewport. On mobile, anchor it to the viewport instead, with a small margin. */
	@media (max-width: 639px) {
		.panel {
			position: fixed;
			top: calc(var(--topbar-height, 48px) + var(--space-1, 4px));
			left: var(--space-2, 8px);
			right: var(--space-2, 8px);
			width: auto;
			max-height: calc(100dvh - var(--topbar-height, 48px) - var(--space-3, 12px));
			display: flex;
			flex-direction: column;
		}

		.panel-body {
			flex: 1 1 auto;
			max-height: none;
		}
	}

	@keyframes panel-in {
		from {
			opacity: 0;
			transform: translateY(-4px) scale(0.98);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.panel-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-2, var(--space-2, 8px));
		padding: var(--sp-3, var(--space-3, 12px)) var(--sp-4, var(--space-4, 16px));
		border-bottom: 1px solid var(--c-border, var(--color-border, #e8ebed));
	}

	.panel-title {
		font-size: var(--text-sm, 14px);
		font-weight: 600;
		color: var(--c-text, var(--color-text, #1a1a1a));
	}

	.mark-all-btn {
		padding: 0;
		border: none;
		background: transparent;
		color: var(--c-accent, var(--color-accent, #0069db));
		font-size: var(--text-xs, 12px);
		font-weight: 500;
		cursor: pointer;
		line-height: 1;
		min-height: var(--touch-target);
		display: inline-flex;
		align-items: center;
	}

	.mark-all-btn:hover {
		text-decoration: underline;
	}

	.mark-all-btn:focus-visible {
		outline: 2px solid var(--c-accent, var(--color-accent, #0069db));
		outline-offset: 2px;
		border-radius: var(--radius-md, 4px);
	}

	.panel-body {
		max-height: 400px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	/* Loading */
	.loading-state {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--sp-8, var(--space-8, 32px));
	}

	.spinner {
		display: block;
		width: 20px;
		height: 20px;
		border: 2px solid var(--c-border, var(--color-border, #e8ebed));
		border-top-color: var(--c-accent, var(--color-accent, #0069db));
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* Empty state */
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--sp-2, var(--space-2, 8px));
		padding: var(--sp-8, var(--space-8, 32px)) var(--sp-4, var(--space-4, 16px));
		color: var(--c-text-muted, var(--color-text-tertiary, #718096));
		font-size: var(--text-sm, 14px);
	}

	.empty-state p {
		margin: 0;
	}

	.empty-icon {
		opacity: 0.4;
	}

	/* Notification list */
	.notification-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.notification-item {
		display: block;
	}

	/* Notification rows */
	.notification-row {
		position: relative;
		display: flex;
		align-items: flex-start;
		gap: var(--sp-2, var(--space-2, 8px));
		width: 100%;
		padding: var(--sp-3, var(--space-3, 12px)) var(--sp-4, var(--space-4, 16px));
		border: none;
		border-bottom: 1px solid var(--c-border, var(--color-border, #e8ebed));
		background: transparent;
		text-align: left;
		cursor: pointer;
		transition: background 0.1s ease;
		min-height: var(--touch-target);
	}

	.notification-row:last-child {
		border-bottom: none;
	}

	.notification-row:hover {
		background: var(--c-bg-subtle, var(--color-bg-secondary, #f8f9fa));
	}

	.notification-row:focus-visible {
		outline: 2px solid var(--c-accent, var(--color-accent, #0069db));
		outline-offset: -2px;
	}

	.notification-row.unread {
		background: var(--c-bg-subtle, var(--color-bg-secondary, #f8f9fa));
	}

	.notification-row.unread:hover {
		background: var(--c-bg, var(--color-bg-tertiary, #f0f1f3));
	}

	.unread-dot {
		flex-shrink: 0;
		display: block;
		width: 8px;
		height: 8px;
		margin-top: 5px;
		border-radius: 50%;
		background: var(--c-accent, var(--color-accent, #0069db));
	}

	.notification-content {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.notification-body {
		margin: 0;
		font-size: var(--text-sm, 14px);
		color: var(--c-text, var(--color-text, #1a1a1a));
		line-height: 1.45;
		overflow: hidden;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
	}

	.notification-time {
		font-size: var(--text-xs, 12px);
		color: var(--c-text-muted, var(--color-text-tertiary, #718096));
		white-space: nowrap;
	}

	/* Footer */
	.panel-footer {
		padding: var(--sp-2, var(--space-2, 8px)) var(--sp-4, var(--space-4, 16px));
		border-top: 1px solid var(--c-border, var(--color-border, #e8ebed));
		text-align: center;
	}

	.see-all-link {
		display: inline-block;
		font-size: var(--text-xs, 12px);
		font-weight: 500;
		color: var(--c-accent, var(--color-accent, #0069db));
		text-decoration: none;
		padding: 4px 8px;
		border-radius: var(--radius-sm, 4px);
		transition: background 0.1s;
		min-height: 32px;
		line-height: 24px;
	}

	.see-all-link:hover {
		background: var(--c-bg-subtle, var(--color-bg-secondary, #f8f9fa));
		text-decoration: underline;
	}

	.see-all-link:focus-visible {
		outline: 2px solid var(--c-accent, var(--color-accent, #0069db));
		outline-offset: 2px;
	}

	/* Screen reader only */
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	@media (prefers-reduced-motion: reduce) {
		.panel {
			animation: none;
		}

		.spinner {
			animation-duration: 1.5s;
		}
	}
</style>
