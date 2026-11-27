<script lang="ts">
	import { onMount } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	type ServerStatus = 'loading' | 'unavailable' | 'ready';
	type PermissionState = 'default' | 'granted' | 'denied' | 'unsupported';
	type SubState = 'unknown' | 'subscribed' | 'unsubscribed';
	type ActionStatus = 'idle' | 'busy' | 'ok' | 'error';

	let serverStatus: ServerStatus = $state('loading');
	let publicKey: string | null = $state(null);
	let permission: PermissionState = $state('default');
	let subscription: SubState = $state('unknown');
	let action: ActionStatus = $state('idle');
	let actionMessage: string = $state('');

	const supportsServiceWorker = typeof window !== 'undefined' && 'serviceWorker' in navigator;
	const supportsPush = typeof window !== 'undefined' && 'PushManager' in window;
	const supportsNotifications = typeof window !== 'undefined' && 'Notification' in window;

	function refreshPermission(): void {
		if (!supportsNotifications) {
			permission = 'unsupported';
			return;
		}
		const p = Notification.permission;
		permission = p === 'granted' || p === 'denied' ? p : 'default';
	}

	async function refreshSubscription(): Promise<void> {
		if (!supportsServiceWorker || !supportsPush) {
			subscription = 'unsubscribed';
			return;
		}
		try {
			const reg = await navigator.serviceWorker.ready;
			const sub = await reg.pushManager.getSubscription();
			subscription = sub ? 'subscribed' : 'unsubscribed';
		} catch {
			subscription = 'unsubscribed';
		}
	}

	onMount(async () => {
		refreshPermission();

		try {
			const res = await fetch('/api/notifications.web-push.publicKey');
			const json = (await res.json()) as {
				ok: boolean;
				data: { enabled: boolean; publicKey: string | null };
			};
			if (json.ok && json.data.enabled && json.data.publicKey) {
				publicKey = json.data.publicKey;
				serverStatus = 'ready';
			} else {
				serverStatus = 'unavailable';
			}
		} catch {
			serverStatus = 'unavailable';
		}

		await refreshSubscription();
	});

	function urlBase64ToUint8Array(base64String: string): Uint8Array {
		const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
		const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
		const raw = atob(base64);
		// Explicit ArrayBuffer (not SharedArrayBuffer) so the result is
		// assignable to BufferSource, which PushSubscriptionOptions requires.
		const buf = new ArrayBuffer(raw.length);
		const out = new Uint8Array(buf);
		for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
		return out;
	}

	function setActionError(msg: string): void {
		action = 'error';
		actionMessage = msg;
	}

	async function enable(): Promise<void> {
		if (!supportsServiceWorker || !supportsPush || !supportsNotifications) {
			setActionError(m.settings_webpush_error_unsupported());
			return;
		}
		if (!publicKey) {
			setActionError(m.settings_webpush_error_unavailable());
			return;
		}

		action = 'busy';
		actionMessage = '';

		try {
			const perm = await Notification.requestPermission();
			permission = perm === 'granted' ? 'granted' : perm === 'denied' ? 'denied' : 'default';
			if (perm !== 'granted') {
				setActionError(m.settings_webpush_error_permission_denied());
				return;
			}

			const reg = await navigator.serviceWorker.ready;
			let sub = await reg.pushManager.getSubscription();
			if (!sub) {
				// Cast: ArrayBufferLike vs ArrayBuffer mismatch in lib.dom is
				// a known TS strictness issue — the runtime value is correct.
				sub = await reg.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
				});
			}

			const json = sub.toJSON() as {
				endpoint?: string;
				keys?: { p256dh?: string; auth?: string };
			};
			if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
				setActionError(m.settings_webpush_error_invalid_subscription());
				return;
			}

			const res = await fetch('/api/notifications.web-push.subscribe', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					endpoint: json.endpoint,
					keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
				}),
			});
			if (!res.ok) {
				setActionError(m.settings_webpush_error_register_failed());
				return;
			}

			subscription = 'subscribed';
			action = 'ok';
			actionMessage = m.settings_webpush_status_subscribed();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		}
	}

	async function disable(): Promise<void> {
		if (!supportsServiceWorker || !supportsPush) return;
		action = 'busy';
		actionMessage = '';

		try {
			const reg = await navigator.serviceWorker.ready;
			const sub = await reg.pushManager.getSubscription();
			if (sub) {
				const endpoint = sub.endpoint;
				await sub.unsubscribe();
				await fetch('/api/notifications.web-push.unsubscribe', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ endpoint }),
				});
			}
			subscription = 'unsubscribed';
			action = 'ok';
			actionMessage = m.settings_webpush_status_unsubscribed();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		}
	}

	async function sendTest(): Promise<void> {
		action = 'busy';
		actionMessage = '';
		try {
			const res = await fetch('/api/notifications.web-push.test', { method: 'POST' });
			const json = (await res.json()) as {
				ok: boolean;
				data?: { delivered: number; subscriptions: number };
			};
			if (!res.ok || !json.ok) {
				setActionError(m.settings_webpush_error_test_failed());
				return;
			}
			action = 'ok';
			actionMessage = m.settings_webpush_test_sent({ count: json.data?.delivered ?? 0 });
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		}
	}
</script>

<section class="webpush card">
	<header class="webpush__header">
		<h2 class="webpush__title">{m.settings_webpush_heading()}</h2>
		<p class="webpush__desc">{m.settings_webpush_desc()}</p>
	</header>

	{#if serverStatus === 'loading'}
		<p class="webpush__status">{m.settings_webpush_status_loading()}</p>
	{:else if serverStatus === 'unavailable'}
		<p class="webpush__status webpush__status--warn">
			{m.settings_webpush_status_server_disabled()}
		</p>
	{:else if !supportsServiceWorker || !supportsPush || !supportsNotifications}
		<p class="webpush__status webpush__status--warn">
			{m.settings_webpush_error_unsupported()}
		</p>
	{:else}
		<dl class="webpush__facts">
			<div class="webpush__fact">
				<dt>{m.settings_webpush_fact_permission()}</dt>
				<dd>
					{#if permission === 'granted'}{m.settings_webpush_perm_granted()}{:else if permission === 'denied'}{m.settings_webpush_perm_denied()}{:else}{m.settings_webpush_perm_default()}{/if}
				</dd>
			</div>
			<div class="webpush__fact">
				<dt>{m.settings_webpush_fact_subscription()}</dt>
				<dd>
					{#if subscription === 'subscribed'}{m.settings_webpush_sub_active()}{:else}{m.settings_webpush_sub_inactive()}{/if}
				</dd>
			</div>
		</dl>

		<div class="webpush__actions">
			{#if subscription !== 'subscribed'}
				<button
					type="button"
					class="btn-primary"
					onclick={enable}
					disabled={action === 'busy' || permission === 'denied'}
				>
					{m.settings_webpush_enable()}
				</button>
			{:else}
				<button
					type="button"
					class="btn-secondary"
					onclick={disable}
					disabled={action === 'busy'}
				>
					{m.settings_webpush_disable()}
				</button>
				<button
					type="button"
					class="btn-secondary"
					onclick={sendTest}
					disabled={action === 'busy'}
				>
					{m.settings_webpush_test()}
				</button>
			{/if}
		</div>

		{#if action === 'ok' && actionMessage}
			<p class="webpush__msg webpush__msg--ok" role="status">{actionMessage}</p>
		{:else if action === 'error' && actionMessage}
			<p class="webpush__msg webpush__msg--err" role="alert">{actionMessage}</p>
		{/if}

		{#if permission === 'denied'}
			<p class="webpush__hint">{m.settings_webpush_hint_unblock()}</p>
		{/if}
	{/if}
</section>

<style>
	.webpush {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6) var(--space-8);
		margin-top: var(--space-5);
	}

	.webpush__header {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.webpush__title {
		margin: 0;
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.webpush__desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.webpush__status {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.webpush__status--warn {
		color: var(--color-warning, var(--color-text-secondary));
	}

	.webpush__facts {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
		gap: var(--space-4);
		margin: 0;
	}

	.webpush__fact {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.webpush__fact dt {
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-secondary);
	}

	.webpush__fact dd {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	.webpush__actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
	}

	.webpush__msg {
		margin: 0;
		font-size: var(--text-sm);
	}

	.webpush__msg--ok {
		color: var(--color-success);
	}

	.webpush__msg--err {
		color: var(--color-danger);
	}

	.webpush__hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		font-style: italic;
	}

	.btn-primary,
	.btn-secondary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		transition: filter var(--transition-fast);
		border: 1px solid transparent;
	}

	.btn-primary {
		background: var(--color-accent);
		color: var(--color-text-inverse);
	}

	.btn-secondary {
		background: var(--color-surface);
		color: var(--color-text);
		border-color: var(--color-border);
	}

	.btn-primary:hover:not(:disabled),
	.btn-secondary:hover:not(:disabled) {
		filter: brightness(1.05);
	}

	.btn-primary:disabled,
	.btn-secondary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.btn-primary:focus-visible,
	.btn-secondary:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
