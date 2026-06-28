<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';
	import { toast } from '$lib/stores/toast.svelte';
	import {
		getHistory,
		getHistoryDiff,
		listCheckpoints,
		createCheckpoint,
		deleteCheckpoint,
		restoreToSeq,
		restoreToCheckpoint,
		type HistoryEntry,
		type HistoryCheckpoint,
		type HistoryDiff,
	} from '$lib/client/documentHistory';

	interface Props {
		documentId: string;
		/** Called after a restore so the editor can reload the document. */
		onrestore?: () => void;
	}
	let { documentId, onrestore }: Props = $props();

	let entries = $state<HistoryEntry[]>([]);
	let checkpoints = $state<HistoryCheckpoint[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let busy = $state(false);
	let newLabel = $state('');
	let expandedKey = $state<string | null>(null);
	let diff = $state<HistoryDiff | null>(null);

	const originLabel = (o: HistoryEntry['origin']): string =>
		({
			editor: m.doc_history_origin_editor(),
			mcp: m.doc_history_origin_mcp(),
			rest: m.doc_history_origin_rest(),
			restore: m.doc_history_origin_restore(),
			import: m.doc_history_origin_import(),
			system: m.doc_history_origin_system(),
		})[o];

	const fmtTime = (iso: string): string => new Date(iso).toLocaleString();
	const keyOf = (e: HistoryEntry): string => `${e.fromSeq}-${e.toSeq}`;

	async function load(id: string): Promise<void> {
		loading = true;
		error = null;
		try {
			[entries, checkpoints] = await Promise.all([getHistory(id), listCheckpoints(id)]);
		} catch (e) {
			error = e instanceof Error ? e.message : m.doc_history_error();
		} finally {
			loading = false;
		}
	}

	// Reload whenever the document changes (reading `documentId` as the arg tracks it).
	$effect(() => {
		void load(documentId);
	});

	async function toggleChanges(e: HistoryEntry): Promise<void> {
		const key = keyOf(e);
		if (expandedKey === key) {
			expandedKey = null;
			diff = null;
			return;
		}
		expandedKey = key;
		diff = null;
		try {
			diff = await getHistoryDiff(documentId, e.fromSeq, e.toSeq, 'lines');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_history_action_failed());
			expandedKey = null;
		}
	}

	async function runRestore(fn: () => Promise<unknown>): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			await fn();
			toast.success(m.doc_history_restored());
			onrestore?.();
			await load(documentId);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_history_action_failed());
		} finally {
			busy = false;
		}
	}

	async function saveCheckpoint(): Promise<void> {
		const label = newLabel.trim();
		if (!label || busy) return;
		busy = true;
		try {
			await createCheckpoint(documentId, label);
			toast.success(m.doc_history_checkpoint_created());
			newLabel = '';
			await load(documentId);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_history_action_failed());
		} finally {
			busy = false;
		}
	}

	async function removeCheckpoint(id: string): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			await deleteCheckpoint(id);
			toast.success(m.doc_history_checkpoint_deleted());
			await load(documentId);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_history_action_failed());
		} finally {
			busy = false;
		}
	}
</script>

<div class="history">
	<header class="history__head">
		<h2 class="history__title">{m.doc_history_title()}</h2>
		<p class="history__desc">{m.doc_history_desc()}</p>
	</header>

	<!-- Checkpoints -->
	<section class="cp" aria-label={m.doc_history_checkpoints()}>
		<h3 class="cp__title">{m.doc_history_checkpoints()}</h3>
		<div class="cp__create">
			<input
				type="text"
				bind:value={newLabel}
				placeholder={m.doc_history_checkpoint_placeholder()}
				maxlength="200"
				disabled={busy}
				onkeydown={(e) => e.key === 'Enter' && saveCheckpoint()}
			/>
			<button
				class="btn"
				type="button"
				onclick={saveCheckpoint}
				disabled={busy || !newLabel.trim()}
			>
				{m.doc_history_checkpoint_save()}
			</button>
		</div>
		{#if checkpoints.length === 0}
			<p class="muted">{m.doc_history_no_checkpoints()}</p>
		{:else}
			<ul class="cp__list">
				{#each checkpoints as cp (cp.id)}
					<li class="cp__item">
						<span class="cp__label">{cp.label}</span>
						<span class="cp__actions">
							<button
								class="btn-sm"
								type="button"
								onclick={() => runRestore(() => restoreToCheckpoint(cp.id))}
								disabled={busy}>{m.doc_history_checkpoint_restore()}</button
							>
							<button
								class="btn-link"
								type="button"
								onclick={() => removeCheckpoint(cp.id)}
								disabled={busy}>{m.doc_history_checkpoint_delete()}</button
							>
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<!-- Timeline -->
	{#if loading}
		<p class="muted">{m.doc_history_loading()}</p>
	{:else if error}
		<p class="error" role="alert">{error}</p>
	{:else if entries.length === 0}
		<p class="muted">{m.doc_history_empty()}</p>
	{:else}
		<ul class="tl">
			{#each entries as e (keyOf(e))}
				<li class="tl__item">
					<div class="tl__row">
						<div class="tl__info">
							<span class="tl__author"
								>{e.authorName ?? m.doc_history_unknown_author()}</span
							>
							<span class="tl__badge">{originLabel(e.origin)}</span>
							<span class="tl__time">{fmtTime(e.endedAt)}</span>
							<span class="tl__count"
								>{m.doc_history_changes_count({ count: e.updateCount })}</span
							>
						</div>
						<div class="tl__actions">
							<button
								class="btn-link"
								type="button"
								onclick={() => toggleChanges(e)}
								disabled={busy}
							>
								{expandedKey === keyOf(e)
									? m.doc_history_hide_changes()
									: m.doc_history_show_changes()}
							</button>
							<button
								class="btn-sm"
								type="button"
								onclick={() => runRestore(() => restoreToSeq(documentId, e.toSeq))}
								disabled={busy}>{m.doc_history_restore()}</button
							>
						</div>
					</div>
					{#if expandedKey === keyOf(e) && diff}
						<div class="tl__diff">
							{#if diff.view === 'lines' && diff.lines.length > 0}
								{#each diff.lines as line, i (i)}
									<div class="dl dl--{line.kind}">{line.text}</div>
								{/each}
							{:else}
								<p class="muted">{m.doc_history_no_diff()}</p>
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.history {
		display: flex;
		flex-direction: column;
		gap: var(--space-4, 1rem);
		padding: var(--space-3, 0.75rem);
	}
	.history__title {
		margin: 0;
		font-size: 1rem;
	}
	.history__desc,
	.muted {
		margin: 0;
		font-size: 0.85em;
		color: var(--color-text-muted, #666);
	}
	.error {
		color: var(--color-danger, #b91c1c);
		font-size: 0.9em;
	}
	.cp {
		display: flex;
		flex-direction: column;
		gap: var(--space-2, 0.5rem);
		padding-bottom: var(--space-3, 0.75rem);
		border-bottom: 1px solid var(--color-border-subtle, #eee);
	}
	.cp__title {
		margin: 0;
		font-size: 0.8rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-muted, #666);
	}
	.cp__create {
		display: flex;
		gap: var(--space-2, 0.5rem);
		flex-wrap: wrap;
	}
	.cp__create input {
		flex: 1 1 8rem;
		min-height: 44px;
		padding: var(--space-1, 0.25rem) var(--space-2, 0.5rem);
		border: 1px solid var(--color-border, #d1d5db);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
	}
	.cp__list,
	.tl {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2, 0.5rem);
	}
	.cp__item,
	.tl__row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2, 0.5rem);
		flex-wrap: wrap;
	}
	.cp__label {
		font-weight: 600;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.cp__actions,
	.tl__actions {
		display: flex;
		gap: var(--space-1, 0.25rem);
	}
	.tl__item {
		padding-block: var(--space-2, 0.5rem);
		border-bottom: 1px solid var(--color-border-subtle, #f0f0f0);
	}
	.tl__info {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: var(--space-1, 0.25rem) var(--space-2, 0.5rem);
		min-width: 0;
	}
	.tl__author {
		font-weight: 600;
	}
	.tl__badge {
		font-size: 0.7em;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1px var(--space-2, 0.5rem);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-surface-subtle, #f0f0f0);
		color: var(--color-text-muted, #555);
	}
	.tl__time,
	.tl__count {
		font-size: 0.8em;
		color: var(--color-text-muted, #666);
	}
	.tl__diff {
		margin-top: var(--space-2, 0.5rem);
		font-family: var(--font-mono, monospace);
		font-size: 0.8em;
		max-height: 16rem;
		overflow: auto;
		border: 1px solid var(--color-border-subtle, #eee);
		border-radius: var(--radius-sm, 6px);
	}
	.dl {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		padding: 1px var(--space-2, 0.5rem);
	}
	.dl--add {
		background: color-mix(in srgb, var(--color-success, #16a34a) 14%, transparent);
	}
	.dl--remove {
		background: color-mix(in srgb, var(--color-danger, #dc2626) 14%, transparent);
	}
	.btn,
	.btn-sm,
	.btn-link {
		min-height: 44px;
		cursor: pointer;
		border-radius: var(--radius-sm, 6px);
	}
	.btn,
	.btn-sm {
		padding: var(--space-1, 0.25rem) var(--space-3, 0.75rem);
		border: 1px solid var(--color-border, #d1d5db);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
	}
	.btn-link {
		padding: var(--space-1, 0.25rem) var(--space-2, 0.5rem);
		border: none;
		background: none;
		color: var(--color-accent, #2563eb);
		text-decoration: underline;
	}
	button:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
</style>
