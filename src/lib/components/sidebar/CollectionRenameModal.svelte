<script lang="ts">
	/**
	 * Rename a collection. Thin form over `renameCollection` (→ POST
	 * /api/collections.update, which already gates on per-collection write
	 * access). Structure + styling mirror the sibling sidebar modals
	 * (SendToModal / FolderShareModal): overlay, focus trap, mobile bottom sheet.
	 */
	import { onMount } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { renameCollection } from './sidebar-actions';

	interface Props {
		collectionId: string;
		currentName: string;
		open: boolean;
		onclose: () => void;
	}

	let { collectionId, currentName, open, onclose }: Props = $props();

	// Server schema caps the name at 100 chars (UpdateCollectionSchema).
	const MAX_NAME_LENGTH = 100;

	let value = $state(currentName);
	let saving = $state(false);

	let dialogEl = $state<HTMLDivElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;
	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	const trimmed = $derived(value.trim());
	const canSave = $derived(trimmed.length > 0 && trimmed !== currentName.trim() && !saving);

	async function submit() {
		if (!canSave) return;
		saving = true;
		const success = await renameCollection(collectionId, trimmed);
		saving = false;
		if (success) onclose();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (!open) return;
		if (e.key === 'Escape') {
			e.stopPropagation();
			onclose();
			return;
		}
		if (e.key === 'Tab' && dialogEl) {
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
			value = currentName;
			previouslyFocused = document.activeElement as HTMLElement | null;
			requestAnimationFrame(() => {
				inputEl?.focus();
				inputEl?.select();
			});
		} else if (previouslyFocused) {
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
			aria-labelledby="crm-title"
			tabindex="-1"
		>
			<div class="modal-header">
				<h2 id="crm-title" class="modal-title">{m.collection_rename_title()}</h2>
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

			<form
				class="modal-body"
				onsubmit={(e) => {
					e.preventDefault();
					void submit();
				}}
			>
				<label class="field-label" for="crm-input">{m.collection_rename_label()}</label>
				<input
					id="crm-input"
					bind:this={inputEl}
					bind:value
					class="name-input"
					type="text"
					maxlength={MAX_NAME_LENGTH}
					autocomplete="off"
					data-testid="collection-rename-input"
				/>

				<div class="modal-actions">
					<button class="btn btn--ghost" type="button" onclick={onclose}>
						{m.collection_rename_cancel()}
					</button>
					<button
						class="btn btn--primary"
						type="submit"
						disabled={!canSave}
						data-testid="collection-rename-save"
					>
						{saving ? m.collection_rename_saving() : m.collection_rename_save()}
					</button>
				</div>
			</form>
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
		max-width: 440px;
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
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-5);
	}
	.field-label {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
		color: var(--color-text-secondary, #4a5568);
	}
	.name-input {
		width: 100%;
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
	}
	.name-input:focus-visible {
		outline: 2px solid var(--color-accent, #0069db);
		outline-offset: 1px;
		border-color: var(--color-accent, #0069db);
	}
	.modal-actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-2);
		margin-top: var(--space-3);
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
</style>
