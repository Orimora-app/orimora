<script lang="ts">
	import { onMount } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { toast, type ToastType } from '#lib/stores/toast.svelte.ts';
	import * as m from '#lib/paraglide/messages.js';

	const TOAST_FLY_X = 64;
	const TOAST_MOTION_MS = 200;
	const TOAST_FADE_ONLY_MS = 150;

	let reduceMotion = $state(false);

	onMount(() => {
		const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
		const sync = () => {
			reduceMotion = mq.matches;
		};
		sync();
		mq.addEventListener('change', sync);
		return () => mq.removeEventListener('change', sync);
	});

	function toastRole(type: ToastType): 'status' | 'alert' {
		return type === 'error' || type === 'warning' ? 'alert' : 'status';
	}

	function toastMotion(
		_node: Element,
		params: { reduceMotion: boolean }
	): {
		duration: number;
		easing?: (t: number) => number;
		css: (t: number, u: number) => string;
	} {
		if (params.reduceMotion) {
			return {
				duration: TOAST_FADE_ONLY_MS,
				css: (t: number) => `opacity: ${t}`,
			};
		}
		return {
			duration: TOAST_MOTION_MS,
			easing: cubicOut,
			css: (t: number, u: number) =>
				`transform: translateX(${u * TOAST_FLY_X}px); opacity: ${t}`,
		};
	}
</script>

<div
	class="toasts"
	aria-live="polite"
	aria-relevant="additions text"
	style="z-index: var(--z-toast, 500);"
>
	{#each toast.items as item (item.id)}
		<div
			class="toast toast--{item.type}"
			role={toastRole(item.type)}
			in:toastMotion={{ reduceMotion }}
			out:toastMotion={{ reduceMotion }}
		>
			<span class="toast__icon" aria-hidden="true">
				{#if item.type === 'success'}
					<svg
						class="toast__svg"
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<circle cx="12" cy="12" r="10" />
						<path d="M8 12l2.5 2.5L16 9" />
					</svg>
				{:else if item.type === 'error'}
					<svg
						class="toast__svg"
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<circle cx="12" cy="12" r="10" />
						<path d="M15 9l-6 6M9 9l6 6" />
					</svg>
				{:else if item.type === 'warning'}
					<svg
						class="toast__svg"
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M12 3 2 20h20L12 3z" />
						<path d="M12 9v5M12 17h.01" />
					</svg>
				{:else}
					<svg
						class="toast__svg"
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<circle cx="12" cy="12" r="10" />
						<path d="M12 16v-4M12 8h.01" />
					</svg>
				{/if}
			</span>
			<p class="toast__message">{item.message}</p>
			<button
				type="button"
				class="toast__dismiss"
				aria-label={m.ui_dismiss_notification()}
				onclick={() => toast.remove(item.id)}
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M18 6L6 18M6 6l12 12" />
				</svg>
			</button>
		</div>
	{/each}
</div>

<style>
	.toasts {
		position: fixed;
		right: var(--space-4);
		bottom: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		max-width: min(100vw - 2 * var(--space-4), 22rem);
		pointer-events: none;
		box-sizing: border-box;
	}

	.toast {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border);
		box-shadow: var(--shadow-md);
		font-size: var(--text-sm);
		line-height: var(--line-height-normal);
		color: var(--color-text);
		pointer-events: auto;
	}

	.toast--success {
		background: var(--color-success-subtle);
		border-color: var(--color-border);
	}

	.toast--success .toast__icon {
		color: var(--color-success);
		flex-shrink: 0;
	}

	.toast--error {
		background: var(--color-danger-subtle);
		border-color: var(--color-border);
	}

	.toast--error .toast__icon {
		color: var(--color-danger);
		flex-shrink: 0;
	}

	.toast--warning {
		background: var(--color-warning-subtle);
		border-color: var(--color-border);
	}

	.toast--warning .toast__icon {
		color: var(--color-warning);
		flex-shrink: 0;
	}

	.toast--info {
		background: var(--color-accent-subtle);
		border-color: var(--color-border);
	}

	.toast--info .toast__icon {
		color: var(--color-accent);
		flex-shrink: 0;
	}

	.toast__svg {
		display: block;
		width: 1.25rem;
		height: 1.25rem;
	}

	.toast__message {
		margin: 0;
		flex: 1;
		min-width: 0;
		word-break: break-word;
	}

	.toast__dismiss {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		margin: -0.25rem -0.25rem -0.25rem 0;
		padding: var(--space-2);
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		cursor: pointer;
		transition:
			background-color var(--transition-base),
			color var(--transition-base);
	}

	.toast__dismiss:hover {
		background: var(--color-bg-overlay);
		color: var(--color-text);
	}

	.toast__dismiss:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.toast__dismiss svg {
		width: 1rem;
		height: 1rem;
		display: block;
	}
</style>
