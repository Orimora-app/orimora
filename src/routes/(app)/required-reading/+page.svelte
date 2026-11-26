<script lang="ts">
	import type { PageData } from './$types';
	import * as m from '#lib/paraglide/messages.js';
	import { invalidate } from '$app/navigation';
	import { toast } from '#lib/stores/toast.svelte.ts';

	let { data }: { data: PageData } = $props();

	type Filter = 'all' | 'open' | 'overdue' | 'done';
	let filter = $state<Filter>('open');
	let submitting = $state<string | null>(null);

	const now = Date.now();
	const isOverdue = (d: Date | null, completed: boolean) =>
		!completed && d !== null && new Date(d).getTime() < now;

	const items = $derived(data.reading.items);
	const filtered = $derived(
		items.filter((i) => {
			if (filter === 'all') return true;
			if (filter === 'done') return i.completed;
			if (filter === 'open') return !i.completed;
			if (filter === 'overdue') return isOverdue(i.dueDate, i.completed);
			return true;
		})
	);

	async function markDone(requiredDocumentId: string) {
		submitting = requiredDocumentId;
		try {
			const res = await fetch('/api/requiredDocuments.complete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ requiredDocumentId }),
			});
			const json = await res.json();
			if (json.ok) {
				toast.success(m.req_read_banner_done());
				await invalidate('app:required-reading');
			} else {
				toast.error(json.error ?? m.req_read_assign_error());
			}
		} catch {
			toast.error(m.req_read_assign_error());
		} finally {
			submitting = null;
		}
	}

	const FILTERS: { key: Filter; label: () => string }[] = [
		{ key: 'all', label: () => m.req_read_filter_all() },
		{ key: 'open', label: () => m.req_read_filter_open() },
		{ key: 'overdue', label: () => m.req_read_filter_overdue() },
		{ key: 'done', label: () => m.req_read_filter_done() },
	];
</script>

<svelte:head><title>{m.req_read_page_title()}</title></svelte:head>

<div class="rr-page">
	<header class="rr-header">
		<h1 class="rr-title">{m.req_read_page_title()}</h1>
		{#if data.reading.total > 0}
			<div
				class="rr-progress"
				role="img"
				aria-label={m.req_read_progress({
					completed: data.reading.completed,
					total: data.reading.total,
				})}
			>
				<div class="rr-progress-bar">
					<div
						class="rr-progress-fill"
						style="width: {data.reading.total > 0
							? Math.round((data.reading.completed / data.reading.total) * 100)
							: 0}%"
					></div>
				</div>
				<span class="rr-progress-text">
					{m.req_read_progress({
						completed: data.reading.completed,
						total: data.reading.total,
					})}
					{#if data.reading.overdue > 0}
						· <span class="rr-overdue-count">
							{data.reading.overdue}
							{m.req_read_overdue()}
						</span>
					{/if}
				</span>
			</div>
		{/if}
	</header>

	{#if data.reading.total === 0}
		<p class="rr-empty">{m.req_read_none_assigned()}</p>
	{:else}
		<nav class="rr-filters" aria-label="Filter">
			{#each FILTERS as f (f.key)}
				<button
					class="rr-filter"
					class:rr-filter--active={filter === f.key}
					onclick={() => (filter = f.key)}
				>
					{f.label()}
				</button>
			{/each}
		</nav>

		{#if filtered.length === 0}
			<p class="rr-empty">
				{filter === 'open' || filter === 'overdue' ? m.req_read_all_done() : '—'}
			</p>
		{:else}
			<ul class="rr-list">
				{#each filtered as item (item.requiredDocumentId)}
					{@const overdue = isOverdue(item.dueDate, item.completed)}
					<li class="rr-item" class:rr-item--done={item.completed}>
						<a class="rr-item-main" href="/doc/{item.documentId}">
							<span class="rr-emoji" aria-hidden="true">{item.emoji ?? '📄'}</span>
							<span class="rr-item-text">
								<span class="rr-item-title">{item.title}</span>
								{#if item.note}<span class="rr-item-note">{item.note}</span>{/if}
							</span>
						</a>
						<div class="rr-item-side">
							{#if item.completed}
								<span class="rr-badge rr-badge--done">
									{item.completedAt
										? m.req_read_completed_on({
												date: new Date(
													item.completedAt
												).toLocaleDateString(),
											})
										: m.req_read_filter_done()}
								</span>
							{:else}
								{#if item.dueDate}
									<span class="rr-due" class:rr-due--overdue={overdue}>
										{overdue
											? m.req_read_overdue()
											: new Date(item.dueDate).toLocaleDateString()}
									</span>
								{/if}
								<button
									class="rr-mark"
									disabled={submitting === item.requiredDocumentId}
									onclick={() => markDone(item.requiredDocumentId)}
								>
									{m.req_read_mark_done()}
								</button>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</div>

<style>
	.rr-page {
		max-width: 720px;
		margin: 0 auto;
		padding: var(--space-5, 24px) var(--space-4, 16px);
	}
	.rr-title {
		font-size: var(--text-xl, 1.4rem);
		font-weight: 700;
		margin: 0 0 var(--space-3, 12px);
	}
	.rr-progress {
		display: flex;
		flex-direction: column;
		gap: var(--space-1, 4px);
		margin-bottom: var(--space-4, 16px);
	}
	.rr-progress-bar {
		height: 8px;
		background: color-mix(in srgb, var(--color-text) 10%, transparent);
		border-radius: 999px;
		overflow: hidden;
	}
	.rr-progress-fill {
		height: 100%;
		background: var(--color-accent);
		transition: width 0.3s ease;
	}
	.rr-progress-text {
		font-size: var(--text-sm, 0.875rem);
		color: var(--color-text-secondary, var(--color-text));
	}
	.rr-overdue-count {
		color: var(--color-red, #d33);
		font-weight: 600;
	}
	.rr-filters {
		display: flex;
		gap: var(--space-2, 8px);
		margin-bottom: var(--space-4, 16px);
		flex-wrap: wrap;
	}
	.rr-filter {
		padding: var(--space-1, 4px) var(--space-3, 12px);
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--color-text) 14%, transparent);
		background: transparent;
		font-size: var(--text-sm, 0.875rem);
		cursor: pointer;
	}
	.rr-filter--active {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: var(--color-on-accent, #fff);
	}
	.rr-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2, 8px);
	}
	.rr-item {
		display: flex;
		align-items: center;
		gap: var(--space-3, 12px);
		padding: var(--space-3, 12px);
		border: 1px solid color-mix(in srgb, var(--color-text) 10%, transparent);
		border-radius: var(--radius-md, 8px);
	}
	.rr-item--done {
		opacity: 0.65;
	}
	.rr-item-main {
		display: flex;
		align-items: center;
		gap: var(--space-3, 12px);
		flex: 1;
		min-width: 0;
		text-decoration: none;
		color: inherit;
	}
	.rr-item-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.rr-item-title {
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.rr-item-note {
		font-size: var(--text-xs, 0.75rem);
		color: var(--color-text-secondary, var(--color-text));
	}
	.rr-item-side {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		flex-shrink: 0;
	}
	.rr-due {
		font-size: var(--text-xs, 0.75rem);
		color: var(--color-text-secondary, var(--color-text));
	}
	.rr-due--overdue {
		color: var(--color-red, #d33);
		font-weight: 600;
	}
	.rr-badge--done {
		font-size: var(--text-xs, 0.75rem);
		color: var(--color-green, #2a2);
	}
	.rr-mark {
		padding: var(--space-1, 4px) var(--space-3, 12px);
		border-radius: var(--radius-sm, 6px);
		border: 1px solid var(--color-accent);
		background: var(--color-accent);
		color: var(--color-on-accent, #fff);
		font-size: var(--text-sm, 0.875rem);
		cursor: pointer;
	}
	.rr-mark:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.rr-empty {
		color: var(--color-text-secondary, var(--color-text));
		padding: var(--space-4, 16px) 0;
	}
</style>
