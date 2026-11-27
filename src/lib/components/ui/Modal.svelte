<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		open: boolean;
		title: string;
		description?: string;
		/** Close callback — called on backdrop click or Escape */
		onclose: () => void;
		/** Footer slot for action buttons */
		actions?: Snippet;
		/** Custom body content */
		children?: Snippet;
		/** Width cap, default 400px */
		maxWidth?: number;
	}

	let { open, title, description, onclose, actions, children, maxWidth = 400 }: Props = $props();

	let dialogEl = $state<HTMLDivElement | null>(null);

	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.stopPropagation();
			onclose();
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

	let previouslyFocused: HTMLElement | null = null;

	$effect(() => {
		if (open && dialogEl) {
			previouslyFocused = document.activeElement as HTMLElement | null;
			requestAnimationFrame(() => {
				const firstFocusable = dialogEl?.querySelector<HTMLElement>(
					'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
				);
				(firstFocusable ?? dialogEl)?.focus();
			});
		} else if (!open && previouslyFocused) {
			previouslyFocused.focus();
			previouslyFocused = null;
		}
	});

	onMount(() => {
		window.addEventListener('keydown', handleKeydown, { capture: true });
		return () => {
			window.removeEventListener('keydown', handleKeydown, { capture: true });
		};
	});
</script>

{#if open}
	<div
		class="modal-overlay"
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
			aria-labelledby="modal-title"
			style="max-width: {maxWidth}px"
			tabindex="-1"
		>
			<div class="modal-header">
				<h2 id="modal-title" class="modal-title">{title}</h2>
				<button class="modal-close" onclick={onclose} aria-label={m.modal_close_aria()}>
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

			{#if description}
				<p class="modal-description">{description}</p>
			{/if}

			{#if children}
				<div class="modal-body">
					{@render children()}
				</div>
			{/if}

			{#if actions}
				<div class="modal-actions">
					{@render actions()}
				</div>
			{/if}
		</div>
	</div>
{/if}

<style>
	.modal-overlay {
		position: fixed;
		inset: 0;
		z-index: var(--z-modal, 100);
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
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 10px);
		padding: 24px 28px;
		width: calc(100vw - 32px);
		box-shadow:
			0 20px 60px rgba(0, 0, 0, 0.15),
			0 4px 12px rgba(0, 0, 0, 0.08);
		animation: modal-in 0.15s ease;
		outline: none;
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

	.modal-header {
		display: flex;
		align-items: flex-start;
		gap: var(--space-3);
		margin-bottom: 10px;
	}

	.modal-title {
		flex: 1;
		font-size: 1.05rem;
		font-weight: 600;
		color: var(--color-text, #1a1a1a);
		margin: 0;
		line-height: 1.3;
	}

	.modal-close {
		display: flex;
		align-items: center;
		justify-content: center;
		width: var(--touch-target);
		height: var(--touch-target);
		flex-shrink: 0;
		border: none;
		border-radius: var(--radius-sm, 5px);
		background: transparent;
		color: var(--color-text-tertiary, #9ca3af);
		cursor: pointer;
		padding: 0;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
		margin-top: -2px;
		margin-right: -6px;
	}

	.modal-close:hover {
		background: var(--color-bg-secondary, #f3f4f6);
		color: var(--color-text, #1a1a1a);
	}

	.modal-description {
		font-size: var(--text-sm, 14px);
		color: var(--color-text-secondary, #6b7280);
		margin: 0 0 20px;
		line-height: 1.5;
	}

	.modal-body {
		margin-bottom: 20px;
	}

	.modal-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	@media (prefers-reduced-motion: reduce) {
		.modal-overlay,
		.modal {
			animation: none;
		}
	}
</style>
