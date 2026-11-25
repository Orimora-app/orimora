<script lang="ts">
	/**
	 * Tells the user why a collaborative document cannot be edited right now:
	 * the live connection is slow to come up, or it could not be set up at all.
	 */
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		kind: 'slow' | 'failed';
	}

	let { kind }: Props = $props();
</script>

<div class="collab-gate-notice" role={kind === 'failed' ? 'alert' : 'status'}>
	{kind === 'failed' ? m.editor_collab_unavailable() : m.editor_collab_connecting_slow()}
</div>

<style>
	.collab-gate-notice {
		padding: var(--space-2) var(--space-4);
		background: var(--color-warning-subtle);
		color: var(--color-text);
		border-block-end: 1px solid var(--color-warning);
		font-size: var(--text-sm);
		text-align: center;
		flex-shrink: 0;
	}
</style>
