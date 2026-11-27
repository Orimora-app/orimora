<script lang="ts">
	/**
	 * Unsent typing found in this browser for an earlier generation of the
	 * document (design v3, decision E5). It cannot be merged any more, but it is
	 * not thrown away silently either: the user can keep it as a file.
	 */
	import * as m from '#lib/paraglide/messages.js';
	import type { BufferConflict } from './local-buffer/local-buffer';

	interface Props {
		/** The conflict to show; set to `null` here once it is discarded. */
		conflict: BufferConflict | null;
		documentId: string | null;
	}

	let { conflict = $bindable(), documentId }: Props = $props();

	function saveAsFile(): void {
		if (!conflict) return;
		const url = URL.createObjectURL(new Blob([conflict.text], { type: 'text/plain' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = `orimora-unsent-${documentId ?? 'document'}.txt`;
		link.click();
		URL.revokeObjectURL(url);
	}

	async function discard(): Promise<void> {
		await conflict?.discard();
		conflict = null;
	}
</script>

{#if conflict}
	<div class="buffer-conflict" role="alert">
		<p>{m.editor_buffer_conflict_text()}</p>
		<div class="buffer-conflict__actions">
			<button type="button" onclick={saveAsFile}>{m.editor_buffer_conflict_save()}</button>
			<button type="button" onclick={discard}>{m.editor_buffer_conflict_discard()}</button>
		</div>
	</div>
{/if}

<style>
	.buffer-conflict {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: var(--space-2) var(--space-4);
		padding: var(--space-2) var(--space-4);
		background: var(--color-warning-subtle);
		color: var(--color-text);
		border-block-end: 1px solid var(--color-warning);
		font-size: var(--text-sm);
		flex-shrink: 0;
	}

	.buffer-conflict p {
		margin: 0;
	}

	.buffer-conflict__actions {
		display: flex;
		gap: var(--space-2);
	}

	.buffer-conflict__actions button {
		min-block-size: var(--touch-target);
		padding-inline: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
		cursor: pointer;
	}

	.buffer-conflict__actions button:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
