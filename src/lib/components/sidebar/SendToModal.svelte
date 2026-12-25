<script lang="ts">
	/**
	 * "Senden an" (Mechanik B, internal/backlog/design-send-to.md): send a document to a
	 * configured push endpoint. Pick an endpoint → confirm (with a "don't ask again"
	 * opt-out persisted as a cross-device user preference) → queued. Each endpoint
	 * also carries an "auto on publish" toggle. Structure + styling mirror
	 * FolderShareModal (overlay, focus trap, mobile bottom sheet).
	 */
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import * as m from '#lib/paraglide/messages.js';

	interface EndpointRow {
		id: string;
		label: string;
		url: string;
		enabled: boolean;
	}

	interface Props {
		documentId: string;
		documentTitle: string | null;
		open: boolean;
		onclose: () => void;
	}

	let { documentId, documentTitle, open, onclose }: Props = $props();

	let loading = $state(false);
	let error = $state<string | null>(null);
	let endpoints = $state<EndpointRow[]>([]);
	let autoIds = $state<Set<string>>(new Set());
	let busyId = $state<string | null>(null);
	let sentId = $state<string | null>(null);
	let confirmId = $state<string | null>(null);
	let dontAskAgain = $state(false);

	const prefs = $derived((page.data.user?.preferences ?? {}) as Record<string, unknown>);
	let skipConfirm = $state(false);

	let dialogEl = $state<HTMLDivElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;
	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	async function fetchData() {
		loading = true;
		error = null;
		try {
			const [epRes, autoRes] = await Promise.all([
				fetch('/api/push.endpoints.list', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: '{}',
				}),
				fetch('/api/push.autoSends.list', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ documentId }),
				}),
			]);
			const epJson = (await epRes.json()) as {
				ok: boolean;
				data?: { endpoints: EndpointRow[] };
			};
			const autoJson = (await autoRes.json()) as {
				ok: boolean;
				data?: { endpointIds: string[] };
			};
			if (!epJson.ok || !epJson.data) throw new Error('endpoints');
			endpoints = epJson.data.endpoints;
			autoIds = new Set(autoJson.ok && autoJson.data ? autoJson.data.endpointIds : []);
		} catch {
			error = m.send_to_error();
		} finally {
			loading = false;
		}
	}

	function onSendClick(id: string) {
		if (skipConfirm) {
			void doSend(id);
		} else {
			confirmId = id;
			dontAskAgain = false;
		}
	}

	async function persistSkipConfirm() {
		try {
			await fetch('/api/users.preferences', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ sendToSkipConfirm: true }),
			});
			skipConfirm = true;
		} catch {
			// Non-fatal: the send still proceeds; the pref just isn't saved.
		}
	}

	async function doSend(id: string) {
		if (busyId) return;
		busyId = id;
		error = null;
		const remember = dontAskAgain;
		confirmId = null;
		try {
			const res = await fetch('/api/push.send', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId, endpointId: id }),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error('send');
			sentId = id;
			setTimeout(() => {
				if (sentId === id) sentId = null;
			}, 2500);
			if (remember) await persistSkipConfirm();
		} catch {
			error = m.send_to_error();
		} finally {
			busyId = null;
		}
	}

	async function toggleAuto(id: string, next: boolean) {
		if (busyId) return;
		busyId = id;
		error = null;
		const snapshot = new Set(autoIds);
		const updated = new Set(autoIds);
		if (next) updated.add(id);
		else updated.delete(id);
		autoIds = updated;
		try {
			const res = await fetch('/api/push.toggleAutoSend', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId, endpointId: id, enabled: next }),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error('toggle');
		} catch {
			autoIds = snapshot;
			error = m.send_to_error();
		} finally {
			busyId = null;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.stopPropagation();
			if (confirmId) confirmId = null;
			else onclose();
			return;
		}
		if (e.key === 'Tab' && open && dialogEl) {
			const focusable = [...dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE)];
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (!first || !last) return;
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}

	$effect(() => {
		if (open) {
			skipConfirm = prefs.sendToSkipConfirm === true;
			previouslyFocused = document.activeElement as HTMLElement | null;
			void fetchData();
			requestAnimationFrame(() => {
				const f = dialogEl?.querySelector<HTMLElement>(
					'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
				);
				(f ?? dialogEl)?.focus();
			});
		} else if (!open && previouslyFocused) {
			previouslyFocused.focus();
			previouslyFocused = null;
		}
	});

	onMount(() => {
		window.addEventListener('keydown', handleKeydown, { capture: true });
		return () => window.removeEventListener('keydown', handleKeydown, { capture: true });
	});
</script>

{#if open}
	<div
		class="overlay"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) onclose();
		}}
	>
		<div
			bind:this={dialogEl}
			class="modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="stm-title"
			tabindex="-1"
		>
			<div class="modal-header">
				<h2 id="stm-title" class="modal-title">
					{m.send_to_modal_title({ title: documentTitle || m.sidebar_untitled() })}
				</h2>
				<button class="close-btn" onclick={onclose} aria-label={m.modal_close_aria()}>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<line x1="18" y1="6" x2="6" y2="18" />
						<line x1="6" y1="6" x2="18" y2="18" />
					</svg>
				</button>
			</div>

			<div class="modal-body">
				<p class="hint-text">{m.send_to_intro()}</p>
				{#if error}
					<p class="error-text" role="alert">{error}</p>
				{/if}

				{#if loading}
					<p class="hint-text">{m.send_to_loading()}</p>
				{:else if endpoints.length === 0}
					<p class="hint-text">{m.send_to_empty()}</p>
				{:else}
					<ul class="ep-list" role="list">
						{#each endpoints as ep (ep.id)}
							<li class="ep-item" class:ep-item--disabled={!ep.enabled}>
								<div class="ep-main">
									<span class="ep-label">{ep.label}</span>
									<span class="ep-url">{ep.url}</span>
								</div>

								{#if confirmId === ep.id}
									<div class="confirm-box">
										<p class="confirm-text">{m.send_to_confirm_text()}</p>
										<label class="dont-ask">
											<input type="checkbox" bind:checked={dontAskAgain} />
											{m.send_to_dont_ask_again()}
										</label>
										<div class="confirm-actions">
											<button
												class="btn btn--ghost"
												onclick={() => (confirmId = null)}
												type="button"
											>
												{m.send_to_cancel()}
											</button>
											<button
												class="btn btn--primary"
												onclick={() => doSend(ep.id)}
												disabled={busyId === ep.id}
												type="button"
											>
												{m.send_to_confirm_send()}
											</button>
										</div>
									</div>
								{:else}
									<div class="ep-actions">
										<label class="auto-toggle">
											<input
												type="checkbox"
												checked={autoIds.has(ep.id)}
												disabled={busyId === ep.id || !ep.enabled}
												onchange={(e) =>
													toggleAuto(
														ep.id,
														(e.currentTarget as HTMLInputElement)
															.checked
													)}
											/>
											{m.send_to_auto_label()}
										</label>
										<button
											class="btn btn--primary"
											onclick={() => onSendClick(ep.id)}
											disabled={busyId === ep.id || !ep.enabled}
											type="button"
										>
											{sentId === ep.id ? m.send_to_sent() : m.send_to_send()}
										</button>
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: var(--z-modal, 400);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-4);
		background: rgba(0, 0, 0, 0.45);
		backdrop-filter: blur(2px);
		animation: overlay-in 0.15s ease;
	}
	@keyframes overlay-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	.modal {
		position: relative;
		background: var(--color-surface, #fff);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-lg, 8px);
		width: calc(100vw - 32px);
		max-width: 520px;
		max-height: calc(100dvh - 64px);
		display: flex;
		flex-direction: column;
		box-shadow: var(--shadow-lg);
		animation: modal-in 0.15s ease;
		outline: none;
		overflow: hidden;
	}
	@keyframes modal-in {
		from {
			opacity: 0;
			transform: scale(0.96) translateY(-4px);
		}
		to {
			opacity: 1;
			transform: scale(1) translateY(0);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.overlay,
		.modal {
			animation: none;
		}
	}
	@media (max-width: 479px) {
		.overlay {
			align-items: flex-end;
			padding: 0;
		}
		.modal {
			width: 100%;
			max-width: 100%;
			border-radius: var(--radius-lg, 8px) var(--radius-lg, 8px) 0 0;
			max-height: 90dvh;
			padding-bottom: env(safe-area-inset-bottom);
		}
	}
	.modal-header {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-5) var(--space-5) var(--space-4);
		border-bottom: 1px solid var(--color-border, #e8ebed);
		flex-shrink: 0;
	}
	.modal-title {
		flex: 1;
		font-size: var(--text-base, 15px);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text, #1a1a1a);
		margin: 0;
		line-height: var(--line-height-tight, 1.3);
	}
	.close-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: var(--touch-target);
		height: var(--touch-target);
		margin: -10px -10px -10px 0;
		padding: 0;
		border: none;
		border-radius: var(--radius-md, 6px);
		background: transparent;
		color: var(--color-text-tertiary, #718096);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}
	.close-btn:hover {
		background: var(--color-bg-secondary, #f8f9fa);
		color: var(--color-text, #1a1a1a);
	}
	.modal-body {
		padding: var(--space-5);
		overflow-y: auto;
		-webkit-overflow-scrolling: touch;
		flex: 1;
		min-height: 0;
	}
	.hint-text {
		font-size: var(--text-sm, 14px);
		color: var(--color-text-secondary, #4a5568);
		margin: 0 0 var(--space-3);
		line-height: var(--line-height-normal, 1.5);
	}
	.error-text {
		font-size: var(--text-sm, 14px);
		color: var(--color-danger, #d83737);
		margin: 0 0 var(--space-3);
	}
	.ep-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.ep-item {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border-radius: var(--radius-md, 6px);
		background: var(--color-bg-secondary, #f8f9fa);
	}
	.ep-item--disabled {
		opacity: 0.6;
	}
	.ep-main {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.ep-label {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
		color: var(--color-text, #1a1a1a);
	}
	.ep-url {
		font-family: var(--font-mono, monospace);
		font-size: 11px;
		color: var(--color-text-tertiary, #718096);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ep-actions {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}
	.auto-toggle,
	.dont-ask {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm, 14px);
		color: var(--color-text-secondary, #4a5568);
		cursor: pointer;
		min-height: var(--touch-target);
	}
	.auto-toggle input,
	.dont-ask input {
		width: 18px;
		height: 18px;
		cursor: pointer;
	}
	.btn {
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border-radius: var(--radius-md, 6px);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
		font-weight: var(--font-weight-medium, 500);
		cursor: pointer;
		border: 1px solid transparent;
		transition: background var(--transition-fast);
	}
	.btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.btn--primary {
		background: var(--color-accent, #0069db);
		color: var(--color-on-accent, #fff);
	}
	.btn--primary:hover:not(:disabled) {
		background: var(--color-accent-hover, #0052b3);
	}
	.btn--ghost {
		background: var(--color-surface, #fff);
		border-color: var(--color-border, #e8ebed);
		color: var(--color-text, #1a1a1a);
	}
	.btn--ghost:hover {
		background: var(--color-bg-secondary, #f8f9fa);
	}
	.confirm-box {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border: 1px solid var(--color-warning-border, #f0d9a8);
		border-radius: var(--radius-md, 6px);
		background: var(--color-warning-subtle, #fdf6e7);
	}
	.confirm-text {
		margin: 0;
		font-size: var(--text-sm, 14px);
		color: var(--color-text, #1a1a1a);
	}
	.confirm-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}
</style>
