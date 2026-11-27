<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';
	import CollabLoadCheck from '#lib/components/settings/CollabLoadCheck.svelte';

	let { data }: { data: PageData } = $props();

	type QueueStats = { waiting: number; active: number; failed: number; healthy: boolean };
	let queueData = $state<{
		queues?: Record<string, QueueStats>;
	} | null>(null);

	const QUEUE_LABELS: Record<string, () => string> = {
		email: () => m.settings_admin_dashboard_queue_email(),
		webhook: () => m.settings_admin_dashboard_queue_webhook(),
		'webhook-cleanup': () => m.settings_admin_dashboard_queue_webhook_cleanup(),
		backup: () => m.settings_admin_dashboard_queue_backup(),
		'git-mirror': () => m.settings_admin_dashboard_queue_git_mirror(),
		push: () => m.settings_admin_dashboard_queue_push(),
	};
	const queueLabel = (name: string): string => QUEUE_LABELS[name]?.() ?? name;
	let queueLoading = $state(true);
	let queueError = $state<string | null>(null);

	async function loadQueueHealth() {
		queueLoading = true;
		queueError = null;
		try {
			const res = await fetch('/api/admin/queue.health');
			const json = (await res.json()) as {
				ok: boolean;
				data?: typeof queueData;
				error?: string;
			};
			if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
			queueData = json.data ?? null;
		} catch (err) {
			queueError = err instanceof Error ? err.message : 'Failed to load queue health';
		} finally {
			queueLoading = false;
		}
	}

	$effect(() => {
		void loadQueueHealth();
	});
</script>

<svelte:head>
	<title>{m.settings_admin_dashboard_title()}</title>
</svelte:head>

<div class="admin-dashboard">
	<h1 class="page-title">{m.settings_admin_dashboard_title()}</h1>

	<div class="stats-grid">
		<div class="stat-card">
			<span class="stat-label">{m.settings_admin_dashboard_users()}</span>
			<span class="stat-value">{data.stats.users}</span>
			{#if data.stats.newUsersLast30Days > 0}
				<span class="stat-note">
					{m.settings_admin_dashboard_new_users({
						count: String(data.stats.newUsersLast30Days),
					})}
				</span>
			{/if}
		</div>
		<div class="stat-card">
			<span class="stat-label">{m.settings_admin_dashboard_documents()}</span>
			<span class="stat-value">{data.stats.documents}</span>
		</div>
		<div class="stat-card">
			<span class="stat-label">{m.settings_admin_dashboard_collections()}</span>
			<span class="stat-value">{data.stats.collections}</span>
		</div>
		<div class="stat-card">
			<span class="stat-label">{m.settings_admin_dashboard_sessions()}</span>
			<span class="stat-value">{data.stats.activeSessions}</span>
		</div>
	</div>

	<section class="card">
		<div class="card-header">
			<h2 class="card-title">{m.settings_admin_dashboard_queue_health()}</h2>
			<button
				class="btn-refresh"
				onclick={() => void loadQueueHealth()}
				disabled={queueLoading}
				aria-label={m.settings_admin_dashboard_refresh_aria()}
			>
				<svg
					width="13"
					height="13"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					class:spinning={queueLoading}
					aria-hidden="true"
				>
					<polyline points="23 4 23 10 17 10" />
					<path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
				</svg>
				{queueLoading
					? m.settings_admin_dashboard_refreshing()
					: m.settings_admin_dashboard_refresh()}
			</button>
		</div>

		{#if queueError}
			<p class="queue-error" role="alert">{queueError}</p>
		{:else if queueData?.queues}
			<div class="queue-grid">
				{#each Object.entries(queueData.queues) as [name, q] (name)}
					<div class="queue-card" class:queue-card--unhealthy={!q.healthy}>
						<div class="queue-name">
							{queueLabel(name)}
							<span
								class="queue-status-dot"
								class:healthy={q.healthy}
								aria-hidden="true"
							></span>
						</div>
						<div class="queue-metrics">
							<span class="queue-metric">
								<span class="metric-label">
									{m.settings_admin_dashboard_queue_waiting()}
								</span>
								{q.waiting}
							</span>
							<span class="queue-metric">
								<span class="metric-label">
									{m.settings_admin_dashboard_queue_active()}
								</span>
								{q.active}
							</span>
							<span class="queue-metric metric--danger">
								<span class="metric-label">
									{m.settings_admin_dashboard_queue_failed()}
								</span>
								{q.failed}
							</span>
						</div>
					</div>
				{/each}
			</div>
		{:else if !queueLoading}
			<p class="queue-empty">{m.settings_admin_dashboard_queue_empty()}</p>
		{/if}
	</section>

	<section class="card">
		<h2 class="card-title">{m.settings_admin_dashboard_system()}</h2>
		<dl class="system-info">
			<div class="system-row">
				<dt>{m.settings_admin_dashboard_node()}</dt>
				<dd><code>Node {data.system.nodeMajor}.x</code></dd>
			</div>
			<div class="system-row">
				<dt>{m.settings_admin_dashboard_platform()}</dt>
				<dd>{data.system.platform}</dd>
			</div>
			<div class="system-row">
				<dt>{m.settings_admin_dashboard_uptime()}</dt>
				<dd>{data.system.uptimeLabel}</dd>
			</div>
			<div class="system-row">
				<dt>{m.settings_admin_dashboard_memory()}</dt>
				<dd>{data.system.memoryMb} MB</dd>
			</div>
		</dl>
	</section>

	<CollabLoadCheck />

	<section class="card">
		<h2 class="card-title">{m.settings_admin_dashboard_tools()}</h2>
		<div class="tools-list">
			<a href="/settings/admin/audit" class="tool-item">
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
					<path d="M9 11l3 3L22 4" /><path
						d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"
					/>
				</svg>
				{m.settings_admin_dashboard_link_audit()}
				<span class="tool-arrow">→</span>
			</a>
			<a href="/settings/admin/gamification" class="tool-item">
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
					<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" /><path
						d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"
					/><path d="M4 22h16" /><path
						d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"
					/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" /><path
						d="M18 2H6v7a6 6 0 0 0 12 0V2z"
					/>
				</svg>
				{m.settings_admin_dashboard_link_gamification()}
				<span class="tool-arrow">→</span>
			</a>
			<a href="/settings/members" class="tool-item">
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
					<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle
						cx="9"
						cy="7"
						r="4"
					/><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
				</svg>
				{m.settings_admin_dashboard_link_members()}
				<span class="tool-arrow">→</span>
			</a>
		</div>
	</section>
</div>

<style>
	.admin-dashboard {
		max-width: 720px;
	}

	.page-title {
		margin: 0 0 var(--space-6);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	/* ── Stats grid ── */
	.stats-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
		gap: var(--space-4);
		margin-bottom: var(--space-6);
	}

	.stat-card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-4) var(--space-5);
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.stat-label {
		font-size: var(--text-xs);
		font-weight: 500;
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.stat-value {
		font-size: 2rem;
		font-weight: 700;
		color: var(--color-text);
		line-height: 1;
		font-variant-numeric: tabular-nums;
	}

	.stat-note {
		font-size: var(--text-xs);
		color: var(--color-success, #10b981);
	}

	/* ── Cards ── */
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
		margin-bottom: var(--space-6);
	}

	.card-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: var(--space-4);
	}

	.card-title {
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0 0 var(--space-4);
	}

	.card-header .card-title {
		margin: 0;
	}

	/* ── Queue section ── */
	.btn-refresh {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		font-family: inherit;
		cursor: pointer;
		transition: background var(--transition-fast);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
		}
		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	.spinning {
		animation: spin 0.7s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.spinning {
			animation: none;
		}
	}

	.queue-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
		gap: var(--space-3);
	}

	.queue-card {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		padding: var(--space-4);
	}

	.queue-card--unhealthy {
		border-color: rgba(239, 68, 68, 0.4);
		background: rgba(239, 68, 68, 0.04);
	}

	.queue-name {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		font-weight: 600;
		margin-bottom: var(--space-3);
		text-transform: capitalize;
	}

	.queue-status-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--color-danger, #ef4444);
		flex-shrink: 0;

		&.healthy {
			background: var(--color-success, #10b981);
		}
	}

	.queue-metrics {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.queue-metric {
		display: flex;
		justify-content: space-between;
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
	}

	.metric-label {
		color: var(--color-text-tertiary);
	}

	.metric--danger {
		color: var(--color-danger, #ef4444);
	}

	.queue-error,
	.queue-empty {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		font-style: italic;
	}

	.queue-error {
		color: var(--color-danger);
	}

	/* ── System info ── */
	.system-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
	}

	.system-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: var(--text-sm);
		padding: var(--space-2) 0;
		border-bottom: 1px solid var(--color-border);

		&:last-child {
			border-bottom: none;
		}
	}

	.system-row dt {
		color: var(--color-text-secondary);
		font-weight: 500;
	}

	.system-row dd {
		margin: 0;
		color: var(--color-text);
		font-variant-numeric: tabular-nums;
	}

	/* ── Admin tools ── */
	.tools-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.tool-item {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-md);
		color: var(--color-text);
		text-decoration: none;
		font-size: var(--text-sm);
		transition: background var(--transition-fast);
		min-height: var(--touch-target);

		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	.tool-arrow {
		margin-left: auto;
		color: var(--color-text-tertiary);
	}

	/* ── Responsive ── */
	@media (max-width: 767px) {
		.stats-grid {
			grid-template-columns: repeat(2, 1fr);
		}
	}
</style>
