<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import {
		getHistory,
		listCheckpoints,
		createCheckpoint,
		deleteCheckpoint,
		restoreToSeq,
		restoreToCheckpoint,
		type HistoryEntry,
		type HistoryCheckpoint,
	} from '#lib/client/documentHistory.ts';

	interface Props {
		documentId: string;
		/** Called after a restore so the editor can reload the document. */
		onrestore?: () => void;
		/**
		 * Open the rich (inline/split) diff for one timeline entry. `toVersion` /
		 * `fromVersion` are the 1-based version labels for the diff banner.
		 */
		oncompare?: (entry: HistoryEntry, toVersion: number, fromVersion: number) => void;
		/** Open the diff of a checkpoint state ↔ the current head ("changes since here"). */
		oncomparecheckpoint?: (label: string, atSeq: number, currentMaxSeq: number) => void;
	}
	let { documentId, onrestore, oncompare, oncomparecheckpoint }: Props = $props();

	let entries = $state<HistoryEntry[]>([]);
	let checkpoints = $state<HistoryCheckpoint[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let busy = $state(false);
	let newLabel = $state('');

	// Current head sequence = newest timeline entry's end (entries are newest-first).
	const currentMaxSeq = $derived(entries[0]?.toSeq ?? 0);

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
				class="cp__input"
				type="text"
				bind:value={newLabel}
				placeholder={m.doc_history_checkpoint_placeholder()}
				maxlength="200"
				disabled={busy}
				onkeydown={(e) => e.key === 'Enter' && saveCheckpoint()}
			/>
			<button
				class="hp-btn hp-btn--primary"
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
								class="hp-btn hp-btn--sm"
								type="button"
								onclick={() =>
									oncomparecheckpoint?.(cp.label, cp.atSeq, currentMaxSeq)}
								disabled={busy || cp.atSeq >= currentMaxSeq}
								title={m.doc_history_changes_since()}
							>
								{m.doc_history_changes_since()}
							</button>
							<button
								class="hp-btn hp-btn--sm"
								type="button"
								onclick={() => runRestore(() => restoreToCheckpoint(cp.id))}
								disabled={busy}
							>
								{m.doc_history_checkpoint_restore()}
							</button>
							<button
								class="hp-btn hp-btn--icon"
								type="button"
								aria-label={m.doc_history_checkpoint_delete()}
								title={m.doc_history_checkpoint_delete()}
								onclick={() => removeCheckpoint(cp.id)}
								disabled={busy}
							>
								<svg
									viewBox="0 0 24 24"
									width="15"
									height="15"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
									aria-hidden="true"
								>
									<path
										d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"
									/>
								</svg>
							</button>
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
			{#each entries as e, i (keyOf(e))}
				<li class="tl__item">
					<div class="tl__head">
						<span class="tl__author">
							{e.authorName ?? m.doc_history_unknown_author()}
						</span>
						<span class="tl__badge tl__badge--{e.origin}">{originLabel(e.origin)}</span>
					</div>
					<div class="tl__meta">
						<span>{fmtTime(e.endedAt)}</span>
						<span class="tl__dot" aria-hidden="true">·</span>
						<span>{m.doc_history_changes_count({ count: e.updateCount })}</span>
					</div>
					<div class="tl__actions">
						<button
							class="hp-btn hp-btn--sm"
							type="button"
							onclick={() =>
								oncompare?.(e, entries.length - i, entries.length - i - 1)}
							disabled={busy}
						>
							{m.doc_history_show_changes()}
						</button>
						<button
							class="hp-btn hp-btn--sm"
							type="button"
							onclick={() => runRestore(() => restoreToSeq(documentId, e.toSeq))}
							disabled={busy}
						>
							{m.doc_history_restore()}
						</button>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.history {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		padding: var(--space-3) var(--space-3) var(--space-4);
	}
	.history__head {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}
	.history__title {
		margin: 0;
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.history__desc,
	.muted {
		margin: 0;
		font-size: var(--text-xs);
		line-height: 1.45;
		color: var(--color-text-secondary);
	}
	.error {
		color: var(--color-danger);
		font-size: var(--text-sm);
	}

	/* ── Checkpoints ── */
	.cp {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding-bottom: var(--space-4);
		border-bottom: 1px solid var(--color-border);
	}
	.cp__title {
		margin: 0;
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-tertiary);
	}
	.cp__create {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.cp__input {
		flex: 1 1 8rem;
		min-height: 36px;
		padding: var(--space-1) var(--space-2);
		font: inherit;
		font-size: var(--text-sm);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
	}
	.cp__input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: -1px;
		border-color: var(--color-accent);
	}
	.cp__list,
	.tl {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}
	.cp__list {
		gap: var(--space-1);
		/* Resizable panel (260–720px) → query the list's own width, not the
		   viewport, to decide when a checkpoint row stacks. */
		container-type: inline-size;
	}
	.cp__item {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) 0;
	}
	/* Narrow panel: stack label above its actions so the label no longer gets
	   crushed to a one-character-wide column ("T e s t"). */
	@container (max-width: 360px) {
		.cp__item {
			flex-direction: column;
			align-items: stretch;
			gap: var(--space-1);
		}
	}
	.cp__label {
		min-width: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
		overflow-wrap: anywhere;
	}
	.cp__actions,
	.tl__actions {
		display: flex;
		gap: var(--space-2);
		flex-shrink: 0;
		/* Let the action buttons wrap rather than overflow once stacked. */
		flex-wrap: wrap;
	}

	/* ── Timeline ── */
	.tl {
		gap: var(--space-1);
	}
	.tl__item {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--color-border);
	}
	.tl__item:last-child {
		border-bottom: none;
	}
	.tl__head {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}
	.tl__author {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.tl__badge {
		font-size: 0.65rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		font-weight: var(--font-weight-medium);
		padding: 2px var(--space-2);
		border-radius: var(--radius-full);
		background: var(--color-surface-muted);
		color: var(--color-text-secondary);
	}
	.tl__badge--restore,
	.tl__badge--import {
		background: var(--color-warning-subtle);
		color: var(--color-warning);
	}
	.tl__badge--mcp,
	.tl__badge--rest {
		background: var(--color-accent-subtle);
		color: var(--color-accent);
	}
	.tl__meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}
	.tl__dot {
		color: var(--color-text-tertiary);
	}
	.tl__actions {
		margin-top: var(--space-1);
	}

	/* ── Buttons (history panel) ── */
	.hp-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-1);
		min-height: 32px;
		padding: var(--space-1) var(--space-3);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		cursor: pointer;
		transition:
			background 0.12s,
			border-color 0.12s;
	}
	.hp-btn:hover:not(:disabled) {
		background: var(--color-surface-muted);
		border-color: var(--color-border-strong);
	}
	.hp-btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}
	.hp-btn--primary {
		color: var(--color-text-inverse);
		background: var(--color-accent);
		border-color: var(--color-accent);
	}
	.hp-btn--primary:hover:not(:disabled) {
		background: var(--color-accent-hover);
		border-color: var(--color-accent-hover);
	}
	.hp-btn--sm {
		min-height: 28px;
		padding: 2px var(--space-2);
		font-size: var(--text-xs);
	}
	.hp-btn--icon {
		min-height: 28px;
		padding: var(--space-1);
		color: var(--color-text-secondary);
	}
	.hp-btn--icon:hover:not(:disabled) {
		color: var(--color-danger);
		background: var(--color-danger-subtle);
		border-color: var(--color-danger-subtle);
	}
	.hp-btn:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
</style>
