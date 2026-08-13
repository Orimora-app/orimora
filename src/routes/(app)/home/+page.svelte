<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { m } from '$lib/paraglide/messages.js';
	import { toast } from '$lib/stores/toast.svelte';
	import { showGamificationToasts } from '$lib/utils/api';
	import EmptyState from '$lib/components/ui/EmptyState.svelte';
	import WelcomeOverlay from '$lib/components/ui/WelcomeOverlay.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let importInput = $state<HTMLInputElement | null>(null);
	let importing = $state(false);

	const greeting = $derived(() => {
		const hour = new Date().getHours();
		if (hour < 12) return m.home_greeting_morning();
		if (hour < 17) return m.home_greeting_afternoon();
		return m.home_greeting_evening();
	});

	async function handleImport(e: Event): Promise<void> {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;

		if (!file.name.endsWith('.md') && !file.name.endsWith('.markdown')) {
			toast.error(m.home_import_md_only());
			return;
		}

		importing = true;
		try {
			const form = new FormData();
			form.append('file', file);
			const res = await fetch('/api/documents.import', { method: 'POST', body: form });
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const json = (await res.json()) as { data: { id: string }; meta?: unknown };
			showGamificationToasts(json as Parameters<typeof showGamificationToasts>[0]);
			const doc = json.data;
			await invalidate('app:collections');
			toast.success(m.home_import_success());
			await goto(`/doc/${doc.id}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.home_import_failed());
		} finally {
			importing = false;
		}
	}

	function formatRelativeTime(date: Date | string): string {
		const d = typeof date === 'string' ? new Date(date) : date;
		const diffMs = Date.now() - d.getTime();
		const diffMin = Math.floor(diffMs / 60_000);
		const diffHours = Math.floor(diffMs / 3_600_000);
		const diffDays = Math.floor(diffMs / 86_400_000);

		if (diffMin < 1) return m.time_just_now();
		if (diffMin < 60) return m.time_minutes_ago({ count: String(diffMin) });
		if (diffHours < 24) return m.time_hours_ago({ count: String(diffHours) });
		if (diffDays < 7) return m.time_days_ago({ count: String(diffDays) });
		return d.toLocaleDateString();
	}
</script>

<svelte:head>
	<title>{m.home_title()}</title>
</svelte:head>

<WelcomeOverlay show={data.showWelcome} teamName={data.teamName} />

<div class="home-page">
	<header class="page-header">
		<div class="header-row">
			<div>
				<h1>{greeting()}, {data.user.name || data.user.email.split('@')[0]}</h1>
				<p class="subtitle">{m.home_subtitle()}</p>
			</div>
			<div class="header-actions">
				<!-- hidden file input triggered by button -->
				<input
					type="file"
					accept=".md,.markdown"
					class="visually-hidden"
					bind:this={importInput}
					onchange={handleImport}
					aria-label={m.home_import_file_label()}
				/>
				<button
					class="import-btn"
					onclick={() => importInput?.click()}
					disabled={importing}
					aria-label={m.home_import_label()}
				>
					{#if importing}
						{m.home_importing()}
					{:else}
						<svg
							width="13"
							height="13"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
							><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline
								points="7 10 12 15 17 10"
							/><line x1="12" y1="15" x2="12" y2="3" /></svg
						>
						{m.home_import_button()}
					{/if}
				</button>
			</div>
		</div>
	</header>

	{#if data.gamification}
		<section id="achievements" class="gamification-widget" aria-label="Gamification">
			<div class="stats-row">
				<div class="stat-card">
					<span class="stat-icon" aria-hidden="true">⚡</span>
					<span class="stat-value">{data.gamification.xp.toLocaleString()}</span>
					<span class="stat-label">XP</span>
				</div>
				<div class="stat-card">
					<span class="stat-icon" aria-hidden="true">🔥</span>
					<span class="stat-value">{data.gamification.streak}</span>
					<span class="stat-label">{m.home_streak_days()}</span>
				</div>
				<div class="stat-card">
					<span class="stat-icon" aria-hidden="true">🏆</span>
					<span class="stat-value">{data.gamification.badges.length}</span>
					<span class="stat-label">{m.home_badges_earned()}</span>
				</div>
			</div>
			{#if data.gamification.badges.length > 0}
				<div class="badge-showcase">
					{#each data.gamification.badges.slice(-6) as badge (badge.id)}
						<span class="badge-pill" title={badge.name}>
							<span aria-hidden="true">{badge.emoji}</span>
							<span class="badge-name">{badge.name}</span>
						</span>
					{/each}
					{#if data.gamification.badges.length > 6}
						<a href="/leaderboard" class="badge-more"
							>+{data.gamification.badges.length - 6}</a
						>
					{/if}
				</div>
			{/if}

			<a href="/leaderboard" class="achievements-leaderboard-link">
				<span aria-hidden="true">🏆</span>
				{m.nav_leaderboard()}
			</a>

			{#if data.gamification.kaizen.total > 0}
				<div class="kaizen-section">
					<div class="kaizen-header">
						<h3 class="kaizen-title">{m.home_kaizen_title()}</h3>
						<span
							class="kaizen-score-badge"
							class:kaizen-high={data.gamification.kaizen.score >= 70}
							class:kaizen-medium={data.gamification.kaizen.score >= 40 &&
								data.gamification.kaizen.score < 70}
							class:kaizen-low={data.gamification.kaizen.score < 40}
						>
							{data.gamification.kaizen.score}/100
						</span>
					</div>
					<p class="kaizen-subtitle">{m.home_kaizen_subtitle()}</p>
					<div
						class="kaizen-track"
						role="progressbar"
						aria-valuenow={data.gamification.kaizen.score}
						aria-valuemin={0}
						aria-valuemax={100}
					>
						<div
							class="kaizen-fill"
							class:kaizen-high={data.gamification.kaizen.score >= 70}
							class:kaizen-medium={data.gamification.kaizen.score >= 40 &&
								data.gamification.kaizen.score < 70}
							class:kaizen-low={data.gamification.kaizen.score < 40}
							style="width: {data.gamification.kaizen.score}%"
						></div>
					</div>
					<div class="kaizen-metrics">
						<div class="kaizen-metric">
							<span class="kaizen-metric-value"
								>{data.gamification.kaizen.revisited}</span
							>
							<span class="kaizen-metric-label">{m.home_kaizen_visited()}</span>
						</div>
						<div class="kaizen-metric">
							<span class="kaizen-metric-value"
								>{data.gamification.kaizen.refined}</span
							>
							<span class="kaizen-metric-label">{m.home_kaizen_refined()}</span>
						</div>
						<div class="kaizen-metric">
							<span class="kaizen-metric-value">{data.gamification.kaizen.fresh}</span
							>
							<span class="kaizen-metric-label">{m.home_kaizen_fresh()}</span>
						</div>
						<div class="kaizen-metric kaizen-metric--stale">
							<span class="kaizen-metric-value">{data.gamification.kaizen.stale}</span
							>
							<span class="kaizen-metric-label">{m.home_kaizen_stale()}</span>
						</div>
					</div>
				</div>
			{/if}
		</section>
	{/if}

	{#if data.requiredDocs && data.requiredDocs.length > 0}
		<section class="required-reading" aria-labelledby="reqread-heading">
			<div class="reqread-head">
				<h2 id="reqread-heading" class="section-title">{m.req_read_home_title()}</h2>
				<a class="reqread-viewall" href="/required-reading">{m.req_read_view_all()}</a>
			</div>
			<div class="reqread-grid">
				{#each data.requiredDocs as doc (doc.requiredDocumentId)}
					{@const due = doc.dueDate ? new Date(doc.dueDate) : null}
					{@const isOverdue = due ? due.getTime() < Date.now() : false}
					{@const isDueSoon = due
						? !isOverdue && due.getTime() - Date.now() < 3 * 86_400_000
						: false}
					<a href="/doc/{doc.documentId}" class="reqread-card">
						<span class="reqread-emoji" aria-hidden="true">{doc.emoji ?? '📄'}</span>
						<span class="reqread-title">{doc.title}</span>
						{#if doc.note}
							<span class="reqread-note">{doc.note}</span>
						{/if}
						{#if due}
							<span
								class="reqread-deadline"
								class:reqread-deadline--overdue={isOverdue}
								class:reqread-deadline--soon={isDueSoon}
							>
								{#if isOverdue}
									{m.req_read_overdue()}
								{:else}
									{due.toLocaleDateString()}
								{/if}
							</span>
						{/if}
					</a>
				{/each}
			</div>
		</section>
	{/if}

	{#if data.recentlyViewed.length > 0}
		<section class="recently-viewed" aria-labelledby="viewed-heading">
			<h2 id="viewed-heading" class="section-title">{m.home_recently_viewed()}</h2>
			<ul class="viewed-list" role="list">
				{#each data.recentlyViewed as doc (doc.id)}
					<li>
						<a href="/doc/{doc.id}" class="viewed-card" title={doc.title}>
							<span class="viewed-icon" aria-hidden="true">{doc.emoji ?? '📄'}</span>
							<span class="viewed-title">{doc.title}</span>
							{#if doc.collectionName}
								<span class="viewed-collection">{doc.collectionName}</span>
							{/if}
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if data.recentDocuments.length === 0}
		<EmptyState title={m.home_empty_title()} description={m.home_empty_description()}>
			{#snippet icon()}
				<svg
					width="24"
					height="24"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
					<polyline points="14 2 14 8 20 8" />
					<line x1="16" y1="13" x2="8" y2="13" />
					<line x1="16" y1="17" x2="8" y2="17" />
					<line x1="10" y1="9" x2="8" y2="9" />
				</svg>
			{/snippet}
		</EmptyState>
	{:else}
		<section aria-labelledby="recent-heading">
			<h2 id="recent-heading" class="section-title">{m.home_recently_updated()}</h2>
			<ul class="doc-list" role="list">
				{#each data.recentDocuments as doc (doc.id)}
					<li>
						<a href="/doc/{doc.id}" class="doc-card">
							<span class="doc-icon" aria-hidden="true">
								{doc.emoji ?? '📄'}
							</span>
							<span class="doc-info">
								<span class="doc-title">{doc.title ?? m.home_untitled()}</span>
								<span class="doc-meta">
									{#if !doc.publishedAt}
										<span class="badge draft">{m.home_draft()}</span>
									{/if}
									<time datetime={new Date(doc.updatedAt).toISOString()}>
										{formatRelativeTime(doc.updatedAt)}
									</time>
								</span>
							</span>
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>

<style>
	.home-page {
		padding: var(--space-10) var(--space-8);
		max-width: 760px;
	}

	.page-header {
		margin-bottom: var(--space-10);
	}

	.header-row {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
	}

	.header-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding-top: 4px;
		flex-shrink: 0;
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
	}

	.import-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px 12px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 6px);
		background: transparent;
		color: var(--color-text-secondary, #6b7280);
		font-size: 13px;
		font-family: inherit;
		cursor: pointer;
		white-space: nowrap;
		transition:
			background var(--transition-base),
			color var(--transition-base);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	h1 {
		font-size: var(--text-3xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin-bottom: var(--space-2);
	}

	.subtitle {
		color: var(--color-text-secondary);
		font-size: var(--text-base);
	}

	.section-title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
		margin: 0 0 var(--space-3);
	}

	.doc-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.doc-card {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-lg);
		text-decoration: none;
		color: var(--color-text);
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-secondary);
			text-decoration: none;
		}
	}

	.doc-icon {
		font-size: 20px;
		line-height: 1;
		flex-shrink: 0;
		width: 28px;
		text-align: center;
	}

	.doc-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.doc-title {
		font-size: var(--text-base);
		font-weight: var(--font-weight-medium);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.doc-meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.badge {
		padding: 1px 6px;
		border-radius: var(--radius-full);
		font-size: 10px;
		font-weight: var(--font-weight-medium);
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.badge.draft {
		background: var(--color-warning-subtle);
		color: var(--color-warning);
	}

	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		padding: var(--space-16) var(--space-8);
		gap: var(--space-4);
		color: var(--color-text-secondary);
	}

	.empty-state h2 {
		font-size: var(--text-xl);
		color: var(--color-text);
		margin: 0;
	}

	.empty-state p {
		font-size: var(--text-base);
		max-width: 400px;
		margin: 0;
	}

	/* ── Gamification widget ── */
	.gamification-widget {
		margin-bottom: var(--space-8, 32px);
		padding: var(--space-4) var(--space-5);
		background: var(--color-surface, #fff);
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 8px);
	}

	.stats-row {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: var(--space-3, 12px);
	}

	.stat-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: var(--space-2) 0;
	}

	.stat-icon {
		font-size: 20px;
		line-height: 1;
	}

	.stat-value {
		font-size: var(--text-xl, 20px);
		font-weight: var(--font-weight-bold, 700);
		color: var(--color-text);
		line-height: 1.2;
	}

	.stat-label {
		font-size: var(--text-xs, 12px);
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.badge-showcase {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: var(--space-3);
		padding-top: var(--space-3);
		border-top: 1px solid var(--color-border, #e5e7eb);
	}

	.badge-pill {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 3px 8px;
		background: var(--color-bg-secondary, #f3f4f6);
		border-radius: var(--radius-full, 99px);
		font-size: 12px;
		color: var(--color-text-secondary);
	}

	.badge-name {
		max-width: 80px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.badge-more {
		display: inline-flex;
		align-items: center;
		padding: 3px 8px;
		font-size: 12px;
		color: var(--color-accent);
		text-decoration: none;
	}

	.badge-more:hover {
		text-decoration: underline;
	}

	.achievements-leaderboard-link {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-1);
		width: fit-content;
		margin-inline: auto;
		margin-block-start: var(--space-4);
		min-height: 44px;
		padding-inline: var(--space-2);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--color-accent);
		text-decoration: none;
		transition: background var(--transition-fast);
	}

	.achievements-leaderboard-link:hover {
		background: var(--color-bg-overlay);
	}

	/* ── Kaizen Score ── */
	.kaizen-section {
		margin-top: var(--space-3);
		padding-top: var(--space-3);
		border-top: 1px solid var(--color-border, #e5e7eb);
	}

	.kaizen-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.kaizen-title {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text);
		margin: 0;
	}

	.kaizen-score-badge {
		font-size: 12px;
		font-weight: 700;
		padding: 2px 8px;
		border-radius: var(--radius-full, 99px);
		line-height: 1.4;
	}

	.kaizen-score-badge.kaizen-high {
		background: rgba(34, 197, 94, 0.12);
		color: #16a34a;
	}

	.kaizen-score-badge.kaizen-medium {
		background: rgba(234, 179, 8, 0.12);
		color: #ca8a04;
	}

	.kaizen-score-badge.kaizen-low {
		background: rgba(239, 68, 68, 0.12);
		color: #dc2626;
	}

	.kaizen-subtitle {
		font-size: var(--text-xs, 12px);
		color: var(--color-text-tertiary);
		margin: 2px 0 8px;
	}

	.kaizen-track {
		height: 6px;
		background: var(--color-bg-secondary, #f3f4f6);
		border-radius: 99px;
		overflow: hidden;
		margin-bottom: var(--space-3);
	}

	.kaizen-fill {
		height: 100%;
		border-radius: 99px;
		transition: width 0.6s cubic-bezier(0.22, 1, 0.36, 1);
	}

	.kaizen-fill.kaizen-high {
		background: linear-gradient(90deg, #22c55e, #4ade80);
	}

	.kaizen-fill.kaizen-medium {
		background: linear-gradient(90deg, #eab308, #facc15);
	}

	.kaizen-fill.kaizen-low {
		background: linear-gradient(90deg, #ef4444, #f87171);
	}

	.kaizen-metrics {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
		gap: var(--space-2);
	}

	.kaizen-metric {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1px;
	}

	.kaizen-metric-value {
		font-size: var(--text-lg, 18px);
		font-weight: var(--font-weight-bold, 700);
		color: var(--color-text);
		line-height: 1.2;
	}

	.kaizen-metric--stale .kaizen-metric-value {
		color: var(--color-warning, #f59e0b);
	}

	.kaizen-metric-label {
		font-size: 10px;
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	/* ── Recently viewed ── */
	.recently-viewed {
		margin-bottom: var(--space-6, 24px);
	}

	.viewed-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
		gap: 8px;
	}

	.viewed-card {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 10px 12px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg, 8px);
		text-decoration: none;
		color: var(--color-text);
		background: var(--color-surface);
		transition:
			background 0.1s,
			border-color 0.1s;
		overflow: hidden;
	}

	.viewed-card:hover {
		background: var(--color-bg-secondary);
		border-color: var(--color-accent);
		text-decoration: none;
	}

	.viewed-icon {
		font-size: 20px;
		line-height: 1;
	}

	.viewed-title {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.viewed-collection {
		font-size: 11px;
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* ── Required Reading Cards ── */
	.required-reading {
		margin-bottom: var(--space-2);
	}

	.reqread-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.reqread-viewall {
		font-size: var(--text-sm, 0.875rem);
		color: var(--color-accent);
		text-decoration: none;
		flex-shrink: 0;
	}

	.reqread-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-3);
	}

	@media (max-width: 767px) {
		.reqread-grid {
			grid-template-columns: 1fr;
		}
	}

	.reqread-card {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		text-decoration: none;
		color: inherit;
		transition:
			border-color var(--transition-fast),
			box-shadow var(--transition-fast);
		min-height: 44px;

		&:hover {
			border-color: var(--color-accent);
			box-shadow: 0 0 0 1px var(--color-accent);
		}
	}

	.reqread-emoji {
		font-size: 20px;
		line-height: 1;
	}

	.reqread-title {
		font-weight: 600;
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	.reqread-note {
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	.reqread-deadline {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		align-self: flex-start;
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
	}

	.reqread-deadline--overdue {
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
		color: var(--color-danger);
	}

	.reqread-deadline--soon {
		background: color-mix(in srgb, var(--color-warning) 15%, transparent);
		color: var(--color-warning);
	}
</style>
