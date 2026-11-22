<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';
</script>

<!--
	Shown by the editor when the collaboration stack could not be set up. The
	editor is frozen in that state: edits made without the Yjs connection would
	never reach the authoritative Yjs state.
-->
<div class="collab-unavailable" role="alert">{m.editor_collab_unavailable()}</div>

<style>
	.collab-unavailable {
		padding: var(--space-2) var(--space-4);
		background: var(--color-warning-subtle);
		color: var(--color-text);
		border-block-end: 1px solid var(--color-warning);
		font-size: var(--text-sm);
		text-align: center;
		flex-shrink: 0;
	}
</style>
