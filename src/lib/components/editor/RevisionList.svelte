<script lang="ts">
	import { toast } from '$lib/stores/toast.svelte';
	import * as m from '$lib/paraglide/messages.js';

	export type RevisionHistoryUi = {
		highlightChanges: boolean;
		selectedRevisionId: string | null;
		headRevisionId: string | null;
	};

	interface Revision {
		id: string;
		revision: number;
		title: string | null;
		createdAt: string;
		authorName: string | null;
	}

	interface Props {
		documentId: string;
		onrestore?: () => void;
		historyUi: RevisionHistoryUi;
	}

	let { documentId, onrestore, historyUi = $bindable() }: Props = $props();

	let revisions = $state<Revision[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let restoringId = $state<string | null>(null);
	let deletingId = $state<string | null>(null);
	let menuOpenId = $state<string | null>(null);

	async function load() {
		loading = true;
		error = null;
		try {
			const res = await fetch(
				`/api/documents.revisions?id=${encodeURIComponent(documentId)}`
			);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const json = (await res.json()) as { ok: boolean; data: Revision[] };
			revisions = json.data;
			const head = revisions[0];
			historyUi.headRevisionId = head ? head.id : null;
		} catch (e) {
			error = e instanceof Error ? e.message : m.revision_error_load();
		} finally {
			loading = false;
		}
	}

	async function restore(revisionId: string) {
		if (restoringId) return;
		menuOpenId = null;
		restoringId = revisionId;
		try {
			const res = await fetch('/api/documents.restore', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: documentId, revisionId }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(body.error ?? `HTTP ${res.status}`);
			}
			toast.success(m.revision_toast_restored());
			historyUi.highlightChanges = false;
			historyUi.selectedRevisionId = null;
			onrestore?.();
			await load();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.revision_toast_restore_failed());
		} finally {
			restoringId = null;
		}
	}

	async function deleteRev(revisionId: string) {
		if (deletingId) return;
		if (!confirm(m.revision_confirm_delete())) return;
		menuOpenId = null;
		deletingId = revisionId;
		try {
			const res = await fetch('/api/documents.deleteRevision', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ revisionId, documentId }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(body.error ?? `HTTP ${res.status}`);
			}
			toast.success(m.revision_toast_deleted());
			await load();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.revision_toast_delete_failed());
		} finally {
			deletingId = null;
		}
	}

	function startOfDay(d: Date): number {
		return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	}

	function dayLabel(iso: string): string {
		const d = new Date(iso);
		const now = new Date();
		const t0 = startOfDay(now);
		const t1 = startOfDay(d);
		const dayMs = 86_400_000;
		const diffDays = Math.round((t0 - t1) / dayMs);
		if (diffDays === 0) return m.revision_today();
		if (diffDays === 1) return m.revision_yesterday();
		if (diffDays < 7) {
			return d.toLocaleDateString(undefined, { weekday: 'long' });
		}
		return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
	}

	type Grouped = { label: string; items: { rev: Revision; index: number }[] };

	const groupedRevisions = $derived.by((): Grouped[] => {
		const map = new Map<string, Grouped>();
		for (let i = 0; i < revisions.length; i++) {
			const rev = revisions[i];
			if (!rev) continue;
			const label = dayLabel(rev.createdAt);
			let g = map.get(label);
			if (!g) {
				g = { label, items: [] };
				map.set(label, g);
			}
			g.items.push({ rev, index: i });
		}
		return [...map.values()];
	});

	function selectRevision(rev: Revision, index: number) {
		if (index === 0) return; // current version has nothing to diff against
		historyUi.highlightChanges = true;
		historyUi.selectedRevisionId = rev.id;
	}

	function formatDetailDate(iso: string): string {
		const d = new Date(iso);
		return d.toLocaleString(undefined, {
			day: 'numeric',
			month: 'long',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		});
	}

	function actionLabel(index: number, authorName: string | null): string {
		const name = authorName ?? m.revision_author_someone();
		if (index === 0) return m.revision_current_version({ name });
		return m.revision_edited({ name });
	}

	function toggleMenu(e: MouseEvent, id: string) {
		e.stopPropagation();
		e.preventDefault();
		menuOpenId = menuOpenId === id ? null : id;
	}

	function closeMenu() {
		menuOpenId = null;
	}

	$effect(() => {
		if (documentId) load();
	});
</script>

<svelte:window onclick={closeMenu} />

<div class="revision-history">
	<header class="revision-history__header">
		<h2 class="revision-history__title" id="revision-history-heading">{m.revision_title()}</h2>
	</header>
	<p class="revision-history__help">
		{m.revision_help()}
	</p>

	{#if loading}
		<div class="revision-history__state">
			<div class="spinner" aria-label={m.revision_loading_label()}></div>
			<span>{m.revision_loading()}</span>
		</div>
	{:else if error}
		<div class="revision-history__state revision-history__state--error">
			<p>{error}</p>
			<button class="retry-btn" onclick={load} type="button">Retry</button>
		</div>
	{:else if revisions.length === 0}
		<div class="revision-history__state revision-history__state--empty">
			<svg
				width="32"
				height="32"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				aria-hidden="true"
			>
				<circle cx="12" cy="12" r="10" />
				<polyline points="12 6 12 12 16 14" />
			</svg>
			<p>{m.revision_empty()}</p>
			<p class="hint">{m.revision_empty_hint()}</p>
		</div>
	{:else}
		<div class="revision-history__timeline" aria-labelledby="revision-history-heading">
			{#each groupedRevisions as group (group.label)}
				<div class="revision-history__group">
					<h3 class="revision-history__group-label">{group.label}</h3>
					<ul class="revision-history__group-list">
						{#each group.items as { rev, index } (rev.id)}
							<li class="revision-history__item-wrap">
								<button
									type="button"
									class="revision-timeline-item"
									class:revision-timeline-item--selected={historyUi.selectedRevisionId ===
										rev.id}
									class:revision-timeline-item--interactive={index > 0}
									disabled={index === 0}
									onclick={() => selectRevision(rev, index)}
								>
									<span class="revision-timeline-item__rail" aria-hidden="true"
									></span>
									<span class="revision-timeline-item__avatar" aria-hidden="true">
										{#if rev.authorName}
											{rev.authorName.charAt(0).toUpperCase()}
										{:else}
											?
										{/if}
									</span>
									<span class="revision-timeline-item__body">
										<span class="revision-timeline-item__action"
											>{actionLabel(index, rev.authorName)}</span
										>
										<time
											class="revision-timeline-item__time"
											datetime={rev.createdAt}
										>
											{formatDetailDate(rev.createdAt)}
										</time>
										{#if index === 0}
											<span class="revision-timeline-item__badge"
												>{m.revision_badge_current()}</span
											>
										{/if}
									</span>
								</button>
								{#if index > 0}
									<div class="revision-timeline-item__menu">
										<button
											type="button"
											class="revision-timeline-item__kebab"
											aria-label={m.revision_menu_label()}
											aria-expanded={menuOpenId === rev.id}
											onclick={(e) => toggleMenu(e, rev.id)}
										>
											<svg
												width="16"
												height="16"
												viewBox="0 0 24 24"
												fill="currentColor"
												aria-hidden="true"
											>
												<circle cx="12" cy="5" r="1.8" />
												<circle cx="12" cy="12" r="1.8" />
												<circle cx="12" cy="19" r="1.8" />
											</svg>
										</button>
										{#if menuOpenId === rev.id}
											<div class="revision-timeline-item__dropdown">
												<button
													type="button"
													class="revision-timeline-item__menu-item"
													disabled={restoringId !== null ||
														deletingId !== null}
													onclick={() => restore(rev.id)}
												>
													{m.revision_menu_restore()}
												</button>
												<button
													type="button"
													class="revision-timeline-item__menu-item revision-timeline-item__menu-item--danger"
													disabled={restoringId !== null ||
														deletingId !== null}
													onclick={() => deleteRev(rev.id)}
												>
													{m.revision_menu_delete()}
												</button>
											</div>
										{/if}
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	.revision-history {
		display: flex;
		flex-direction: column;
		min-height: 0;
		padding: 0 var(--space-3) var(--space-4);
	}

	.revision-history__header {
		padding: var(--space-2) 0 var(--space-3);
		border-bottom: 1px solid var(--color-border);
		margin-bottom: var(--space-3);
	}

	.revision-history__title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.revision-history__help {
		margin: 0 0 var(--space-4);
		font-size: var(--text-xs);
		line-height: 1.45;
		color: var(--color-text-secondary);
		padding: 0 var(--space-1);
	}

	.revision-history__state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		padding: var(--space-10) var(--space-4);
		text-align: center;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}

	.revision-history__state--error {
		color: var(--color-danger);
	}

	.revision-history__state--empty svg {
		opacity: 0.4;
	}

	.hint {
		font-size: var(--text-xs);
		opacity: 0.75;
		margin: 0;
	}

	.revision-history__timeline {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
	}

	.revision-history__group-label {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
		padding-left: var(--space-1);
	}

	.revision-history__group-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0;
	}

	.revision-history__item-wrap {
		position: relative;
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: start;
		gap: var(--space-1);
	}

	.revision-timeline-item {
		display: grid;
		grid-template-columns: auto auto 1fr;
		align-items: start;
		gap: var(--space-2);
		width: 100%;
		min-height: 44px;
		padding: var(--space-2) var(--space-2) var(--space-3);
		margin: 0;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		text-align: left;
		font: inherit;
		color: inherit;
		cursor: default;
		position: relative;
	}

	.revision-timeline-item--interactive {
		cursor: pointer;
	}

	.revision-timeline-item--interactive:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}

	.revision-timeline-item--selected {
		background: var(--color-accent-subtle);
		box-shadow: inset 0 0 0 1px var(--color-accent);
	}

	.revision-timeline-item:disabled {
		opacity: 1;
		cursor: default;
	}

	.revision-timeline-item__rail {
		grid-column: 1;
		width: 2px;
		min-height: 100%;
		align-self: stretch;
		margin-left: 11px;
		background: var(--color-border);
		border-radius: 1px;
	}

	.revision-timeline-item__avatar {
		grid-column: 2;
		width: 28px;
		height: 28px;
		border-radius: var(--radius-full);
		background: var(--color-accent-subtle);
		color: var(--color-accent);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		margin-top: 2px;
	}

	.revision-timeline-item__body {
		grid-column: 3;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.revision-timeline-item__action {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
		line-height: 1.35;
	}

	.revision-timeline-item__time {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.revision-timeline-item__badge {
		display: inline-flex;
		align-self: flex-start;
		margin-top: var(--space-1);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		color: var(--color-accent);
		background: var(--color-surface);
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		border: 1px solid var(--color-accent-subtle);
	}

	.revision-timeline-item__menu {
		position: relative;
		padding-top: var(--space-1);
	}

	.revision-timeline-item__kebab {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		margin: -6px 0;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-tertiary);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.revision-timeline-item__kebab:hover {
		background: var(--color-bg-secondary);
		color: var(--color-text);
	}

	.revision-timeline-item__dropdown {
		position: absolute;
		top: 100%;
		right: 0;
		z-index: var(--z-dropdown, 100);
		min-width: 180px;
		padding: var(--space-1);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-md);
	}

	.revision-timeline-item__menu-item {
		display: block;
		width: 100%;
		padding: var(--space-2) var(--space-3);
		min-height: 44px;
		border: none;
		border-radius: var(--radius-sm);
		background: transparent;
		font-size: var(--text-sm);
		text-align: left;
		color: var(--color-text);
		cursor: pointer;
		font-family: inherit;
	}

	.revision-timeline-item__menu-item:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}

	.revision-timeline-item__menu-item:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.revision-timeline-item__menu-item--danger {
		color: var(--color-danger);
	}

	.revision-timeline-item__menu-item--danger:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-danger) 10%, transparent);
	}

	.retry-btn {
		font-size: var(--text-sm);
		min-height: 44px;
		padding: var(--space-2) var(--space-4);
		border: 1px solid currentColor;
		border-radius: var(--radius-md);
		background: transparent;
		cursor: pointer;
		color: inherit;
	}

	.spinner {
		width: 24px;
		height: 24px;
		border: 2px solid var(--color-border);
		border-top-color: var(--color-accent);
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.spinner {
			animation: none;
			opacity: 0.5;
		}
	}
</style>
