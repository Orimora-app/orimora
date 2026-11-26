<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { COLLAB_LOAD_FAILED_REASON } from '#lib/shared/collab-reasons.ts';

	type ConnectionState = 'connected' | 'connecting' | 'disconnected' | 'denied' | 'load_failed';

	interface Props {
		/** HocuspocusProvider instance (typed loosely to avoid SSR import issues). */
		provider: {
			on: (event: string, fn: (data?: unknown) => void) => void;
			off: (event: string, fn: (data?: unknown) => void) => void;
		} | null;
		/** Whether unsent changes are kept on this device (local buffer), to say so. */
		syncStatus?: { keptOnDevice: boolean } | null;
	}

	let { provider, syncStatus = null }: Props = $props();
	let status = $state<ConnectionState>('connecting');
	let visible = $state(false);

	// The connection is created after this component mounts (the editor sets it
	// up asynchronously) and changes when another document opens, so the
	// listeners follow the prop instead of being attached once on mount.
	$effect(() => {
		const current = provider;
		if (!current) return;

		function onStatus(data?: unknown) {
			// A rejection is terminal: the provider fires a final `status:
			// disconnected` when the rejected socket is torn down — that
			// must not repaint the banner into a generic "offline".
			if (status === 'denied' || status === 'load_failed') return;
			const s = (data as { status?: string } | undefined)?.status;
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

		function onAuthFailed(data?: unknown) {
			const reason = (data as { reason?: string } | undefined)?.reason;
			status = reason === COLLAB_LOAD_FAILED_REASON ? 'load_failed' : 'denied';
			visible = true;
		}

		current.on('status', onStatus);
		current.on('authenticationFailed', onAuthFailed);
		return () => {
			current.off('status', onStatus);
			current.off('authenticationFailed', onAuthFailed);
			// The next connection starts without the previous one's banner.
			status = 'connecting';
			visible = false;
		};
	});
</script>

{#if visible && status !== 'connected'}
	<div
		class="connection-status"
		class:connection-status--connecting={status === 'connecting'}
		class:connection-status--disconnected={status === 'disconnected'}
		class:connection-status--denied={status === 'denied' || status === 'load_failed'}
		role="status"
		aria-live="polite"
	>
		{#if status === 'connecting'}
			{m.ui_reconnecting()}
		{:else if status === 'disconnected'}
			{syncStatus?.keptOnDevice ? m.ui_offline_buffered() : m.ui_offline()}
		{:else if status === 'denied'}
			{m.ui_collab_access_denied()}
		{:else if status === 'load_failed'}
			{m.ui_collab_load_failed()}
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

	.connection-status--denied {
		background: var(--color-danger, #ef4444);
	}
</style>
