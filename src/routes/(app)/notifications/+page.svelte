<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { enhance } from '$app/forms';
	import * as m from '#lib/paraglide/messages.js';
	import { navigateToNotification } from '#lib/utils/notification-navigation.ts';
	import type { PageData } from './$types';

	interface Props {
		data: PageData;
	}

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

	let { data }: Props = $props();

	let notifications = $state<NotificationRow[]>([]);
	let hasMore = $state(false);
	let loadingMore = $state(false);
	let filter = $state<'all' | 'unread'>('all');

	const PAGE_SIZE = 30;

	// Sync from server data whenever data changes.
	// Spread to plain objects so no Svelte proxy enters the $state array.
	$effect(() => {
		notifications = (data.notifications as NotificationRow[]).map((n) => ({ ...n }));
		hasMore = data.hasMore;
		filter = data.filter as 'all' | 'unread';
	});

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

	async function markRead(notification: NotificationRow) {
		if (!notification.read) {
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
				// optimistic update applied – silent failure acceptable
			}
			await invalidate('app:notifications');
		}

		if (notification.url) {
			await navigateToNotification(notification.url);
		}
	}

	async function loadMore() {
		if (loadingMore || !hasMore) return;

		loadingMore = true;
		try {
			const onlyUnread = filter === 'unread';
			const url = `/api/notifications.list?offset=${notifications.length}${onlyUnread ? '&unread=1' : ''}`;
			const res = await fetch(url);
			const payload = (await res.json()) as
				| {
						ok: true;
						data: { notifications: NotificationRow[]; hasMore: boolean };
				  }
				| { ok: false; error: string };

			if (res.ok && payload.ok) {
				notifications = [
					...notifications,
					...(payload.data.notifications ?? []).map((n) => ({ ...n })),
				];
				hasMore = payload.data.hasMore;
			}
		} catch {
			// network error – don't crash
		} finally {
			loadingMore = false;
		}
	}

	const NOTIF_TABS: Array<'all' | 'unread'> = ['all', 'unread'];

	function handleNotifTabKeydown(e: KeyboardEvent) {
		const idx = NOTIF_TABS.indexOf(filter);
		let next = idx;
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
			e.preventDefault();
			next = (idx + 1) % NOTIF_TABS.length;
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			e.preventDefault();
			next = (idx - 1 + NOTIF_TABS.length) % NOTIF_TABS.length;
		} else {
			return;
		}
		const tab = NOTIF_TABS[next];
		if (!tab) return;
		switchFilter(tab);
		document.getElementById(`notif-tab-${tab}`)?.focus();
	}

	function switchFilter(newFilter: 'all' | 'unread') {
		const url = newFilter === 'unread' ? '/notifications?filter=unread' : '/notifications';
		goto(url);
	}
</script>

<svelte:head>
	<title>{m.notification_page_title()} – {m.app_name()}</title>
</svelte:head>

<div class="notifications-page">
	<div class="page-header">
		<div class="header-top">
			<h1 class="page-title">{m.notification_page_title()}</h1>

			{#if data.unreadCount > 0}
				<form
					method="POST"
					action="?/markAllRead"
					use:enhance={() =>
						async ({ result, update }) => {
							await update({ reset: false });
							if (result.type === 'success') {
								notifications = notifications.map((n) => ({ ...n, read: true }));
							}
						}}
				>
					<button type="submit" class="mark-all-btn">
						{m.notification_mark_all_read()}
					</button>
				</form>
			{/if}
		</div>

		<div class="filter-tabs" role="tablist" aria-label="Filter">
			<button
				id="notif-tab-all"
				type="button"
				role="tab"
				class="filter-tab"
				class:active={filter === 'all'}
				aria-selected={filter === 'all'}
				tabindex={filter === 'all' ? 0 : -1}
				onclick={() => switchFilter('all')}
				onkeydown={handleNotifTabKeydown}
			>
				{m.notification_filter_all()}
			</button>
			<button
				id="notif-tab-unread"
				type="button"
				role="tab"
				class="filter-tab"
				class:active={filter === 'unread'}
				aria-selected={filter === 'unread'}
				tabindex={filter === 'unread' ? 0 : -1}
				onclick={() => switchFilter('unread')}
				onkeydown={handleNotifTabKeydown}
			>
				{m.notification_filter_unread()}
				{#if data.unreadCount > 0}
					<span class="unread-badge">
						{data.unreadCount > 99 ? '99+' : data.unreadCount}
					</span>
				{/if}
			</button>
		</div>
	</div>

	<div class="notifications-list-wrapper">
		{#if notifications.length === 0}
			<div class="empty-state">
				<svg
					width="40"
					height="40"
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
				<p>{m.notification_page_empty()}</p>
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
							<div class="notification-indicator">
								{#if !notification.read}
									<span
										class="unread-dot"
										aria-label={m.notification_unread_aria()}
									></span>
								{:else}
									<span class="read-placeholder" aria-hidden="true"></span>
								{/if}
							</div>

							<div class="notification-content">
								<p class="notification-body">{notification.body}</p>
								<time
									class="notification-time"
									datetime={notification.createdAt}
									title={new Date(notification.createdAt).toLocaleString()}
								>
									{relativeTime(notification.createdAt)}
								</time>
							</div>

							{#if notification.url}
								<svg
									class="chevron-icon"
									width="14"
									height="14"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									aria-hidden="true"
								>
									<polyline points="9 18 15 12 9 6" />
								</svg>
							{/if}
						</button>
					</li>
				{/each}
			</ul>

			<div class="load-more-area">
				{#if hasMore}
					<button
						type="button"
						class="load-more-btn"
						onclick={loadMore}
						disabled={loadingMore}
						aria-busy={loadingMore}
					>
						{#if loadingMore}
							{m.notification_load_more_loading()}
						{:else}
							{m.notification_load_more()}
						{/if}
					</button>
				{:else if notifications.length >= PAGE_SIZE}
					<p class="no-more">{m.notification_no_more()}</p>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	.notifications-page {
		max-width: 680px;
		margin: 0 auto;
		padding: 32px 24px 64px;
		box-sizing: border-box;
		width: 100%;
	}

	.page-header {
		margin-bottom: 24px;
	}

	.header-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 16px;
		flex-wrap: wrap;
	}

	.page-title {
		font-size: 22px;
		font-weight: 700;
		color: var(--color-text, #1a1a1a);
		margin: 0;
		font-family: var(--font-sans, system-ui, sans-serif);
	}

	.mark-all-btn {
		padding: 6px 12px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-md, 8px);
		background: transparent;
		color: var(--color-accent, #0069db);
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background 0.1s,
			border-color 0.1s;
		min-height: var(--touch-target);
	}

	.mark-all-btn:hover {
		background: var(--color-bg-secondary, #f8f9fa);
		border-color: var(--color-accent, #0069db);
	}

	.mark-all-btn:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: 2px;
	}

	/* Filter tabs */
	.filter-tabs {
		display: flex;
		gap: 4px;
		border-bottom: 1px solid var(--color-border, #e5e7eb);
		padding-bottom: 0;
	}

	.filter-tab {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 8px 14px;
		border: none;
		border-bottom: 2px solid transparent;
		background: transparent;
		color: var(--color-text-secondary, #6b7280);
		font-size: 14px;
		font-weight: 500;
		cursor: pointer;
		transition:
			color 0.12s,
			border-color 0.12s;
		margin-bottom: -1px;
		min-height: var(--touch-target);
	}

	.filter-tab:hover {
		color: var(--color-text, #1a1a1a);
	}

	.filter-tab.active {
		color: var(--color-accent, #0069db);
		border-bottom-color: var(--color-accent, #0069db);
	}

	.filter-tab:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: -2px;
		border-radius: 4px 4px 0 0;
	}

	.unread-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 18px;
		height: 18px;
		padding: 0 5px;
		border-radius: 9999px;
		background: var(--color-accent, #0069db);
		color: var(--color-on-accent, #fff);
		font-size: 11px;
		font-weight: 600;
	}

	/* Notification list */
	.notifications-list-wrapper {
		margin-top: 8px;
	}

	.notification-list {
		list-style: none;
		margin: 0;
		padding: 0;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 12px);
		overflow: hidden;
	}

	.notification-item {
		display: block;
	}

	.notification-item + .notification-item {
		border-top: 1px solid var(--color-border, #e5e7eb);
	}

	.notification-row {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		width: 100%;
		padding: 14px 16px;
		border: none;
		background: transparent;
		text-align: left;
		cursor: pointer;
		transition: background 0.1s;
		min-height: 56px;
	}

	.notification-row:hover {
		background: var(--color-bg-secondary, #f8f9fa);
	}

	.notification-row:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: -2px;
	}

	.notification-row.unread {
		background: color-mix(in srgb, var(--color-accent, #0069db) 4%, transparent);
	}

	.notification-row.unread:hover {
		background: color-mix(in srgb, var(--color-accent, #0069db) 8%, transparent);
	}

	.notification-indicator {
		flex-shrink: 0;
		width: 10px;
		display: flex;
		align-items: center;
		justify-content: center;
		padding-top: 5px;
	}

	.unread-dot {
		display: block;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--color-accent, #0069db);
	}

	.read-placeholder {
		display: block;
		width: 8px;
		height: 8px;
	}

	.notification-content {
		flex: 1;
		min-width: 0;
	}

	.notification-body {
		margin: 0 0 4px;
		font-size: 14px;
		color: var(--color-text, #1a1a1a);
		line-height: 1.5;
		word-break: break-word;
	}

	.notification-time {
		font-size: 12px;
		color: var(--color-text-tertiary, #9ca3af);
	}

	.chevron-icon {
		flex-shrink: 0;
		color: var(--color-text-tertiary, #9ca3af);
		margin-top: 3px;
	}

	/* Empty state */
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 12px;
		padding: 64px 24px;
		color: var(--color-text-tertiary, #9ca3af);
		font-size: 14px;
		border: 1px dashed var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 12px);
	}

	.empty-state p {
		margin: 0;
	}

	.empty-icon {
		opacity: 0.4;
	}

	/* Load more */
	.load-more-area {
		margin-top: 20px;
		display: flex;
		justify-content: center;
	}

	.load-more-btn {
		padding: 10px 24px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-md, 8px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: 14px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background 0.1s,
			border-color 0.1s;
		min-height: var(--touch-target);
	}

	.load-more-btn:hover:not(:disabled) {
		background: var(--color-bg-secondary, #f8f9fa);
		border-color: var(--color-accent, #0069db);
	}

	.load-more-btn:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.load-more-btn:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: 2px;
	}

	.no-more {
		font-size: 13px;
		color: var(--color-text-tertiary, #9ca3af);
		margin: 0;
	}

	@media (max-width: 767px) {
		.notifications-page {
			padding: 16px 16px 48px;
		}

		.page-title {
			font-size: 18px;
		}
	}
</style>
