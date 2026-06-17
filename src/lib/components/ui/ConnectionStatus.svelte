<script lang="ts">
	import { onMount } from 'svelte';
	import * as m from '$lib/paraglide/messages.js';

	type ConnectionState = 'connected' | 'connecting' | 'disconnected';

	interface Props {
		/** HocuspocusProvider instance (typed loosely to avoid SSR import issues). */
		provider: {
			on: (event: string, fn: (data: { status: string }) => void) => void;
			off: (event: string, fn: (data: { status: string }) => void) => void;
		} | null;
	}

	let { provider }: Props = $props();
	let status = $state<ConnectionState>('connecting');
	let visible = $state(false);

	onMount(() => {
		if (!provider) return;

		function onStatus({ status: s }: { status: string }) {
			if (s === 'connected') {
				status = 'connected';
				visible = true;
				setTimeout(() => {
					if (status === 'connected') visible = false;
				}, 2000);
			} else if (s === 'connecting') {
				status = 'connecting';
				visible = true;
			} else {
				status = 'disconnected';
				visible = true;
			}
		}

		provider.on('status', onStatus);
		return () => {
			provider.off('status', onStatus);
		};
	});
</script>

{#if visible && status !== 'connected'}
	<div
		class="connection-status"
		class:connection-status--connecting={status === 'connecting'}
		class:connection-status--disconnected={status === 'disconnected'}
		role="status"
		aria-live="polite"
	>
		{#if status === 'connecting'}
			{m.ui_reconnecting()}
		{:else if status === 'disconnected'}
			{m.ui_offline()}
		{/if}
	</div>
{/if}

<style>
	.connection-status {
		text-align: center;
		padding: 6px 16px;
		font-size: 13px;
		font-weight: 500;
		color: #fff;
		transition: opacity 0.3s ease;
		flex-shrink: 0;
	}

	.connection-status--connecting {
		background: var(--color-warning, #f59e0b);
	}

	.connection-status--disconnected {
		background: var(--color-danger, #ef4444);
	}
</style>
