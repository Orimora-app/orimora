<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		/** Text content of the footnote being edited */
		content: string;
		/** Pixel offset from the left edge of the editor container */
		x: number;
		/** Pixel offset from the top edge of the editor container */
		y: number;
		/** Called when the user confirms the edit (Enter, save button, or blur) */
		onsave: (content: string) => void;
		/** Called when the popover should be closed without saving */
		onclose: () => void;
	}

	let { content, x, y, onsave, onclose }: Props = $props();

	let draft = $state(untrack(() => content));
	let inputEl = $state<HTMLTextAreaElement | null>(null);

	onMount(() => {
		inputEl?.focus();
		inputEl?.select();
	});

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			onsave(draft.trim());
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			onclose();
		}
	}

	function onBlur() {
		setTimeout(() => {
			if (document.activeElement?.closest('.footnote-popover') === null) {
				onsave(draft.trim());
			}
		}, 150);
	}
</script>

<div
	class="footnote-popover"
	style="left: {x}px; top: {y}px"
	role="dialog"
	aria-label={m.footnote_edit_label()}
>
	<div class="footnote-popover__header">
		<span class="footnote-popover__label">{m.footnote_label()}</span>
		<button
			type="button"
			class="footnote-popover__close"
			onclick={onclose}
			aria-label={m.footnote_close()}
		>
			<svg
				width="12"
				height="12"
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
	<textarea
		bind:this={inputEl}
		bind:value={draft}
		class="footnote-popover__input"
		rows={3}
		placeholder={m.footnote_placeholder()}
		onkeydown={onKeydown}
		onblur={onBlur}></textarea>
	<div class="footnote-popover__footer">
		<span class="footnote-popover__hint">{m.footnote_keyboard_hint()}</span>
		<button type="button" class="footnote-popover__save" onclick={() => onsave(draft.trim())}>
			{m.save()}
		</button>
	</div>
</div>

<style>
	.footnote-popover {
		position: absolute;
		z-index: 200;
		width: 320px;
		background: var(--color-surface, #fff);
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 10px);
		box-shadow:
			0 8px 32px rgba(0, 0, 0, 0.12),
			0 2px 8px rgba(0, 0, 0, 0.08);
		transform: translateY(calc(-100% - 10px));
		max-width: min(320px, calc(100vw - 24px));
	}

	.footnote-popover__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 12px 6px;
		border-bottom: 1px solid var(--color-border, #e5e7eb);
	}

	.footnote-popover__label {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-secondary, #6b7280);
	}

	.footnote-popover__close {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		border: none;
		background: none;
		cursor: pointer;
		border-radius: var(--radius-sm, 4px);
		color: var(--color-text-secondary, #6b7280);
	}

	.footnote-popover__close:hover {
		background: var(--color-bg-secondary, #f3f4f6);
		color: var(--color-text, #111);
	}

	.footnote-popover__input {
		display: block;
		width: 100%;
		padding: 10px 12px;
		border: none;
		border-bottom: 1px solid var(--color-border, #e5e7eb);
		background: transparent;
		font-family: var(--font-sans);
		font-size: 0.875rem;
		line-height: 1.5;
		color: var(--color-text, #111);
		resize: none;
		outline: none;
		box-sizing: border-box;
	}

	.footnote-popover__input::placeholder {
		color: var(--color-text-tertiary, #9ca3af);
	}

	.footnote-popover__footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 10px 8px;
		gap: 8px;
	}

	.footnote-popover__hint {
		font-size: 0.6875rem;
		color: var(--color-text-tertiary, #9ca3af);
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.footnote-popover__save {
		flex-shrink: 0;
		padding: 4px 12px;
		background: var(--color-accent, #6366f1);
		color: var(--color-on-accent, #fff);
		border: none;
		border-radius: var(--radius-md, 6px);
		font-size: 0.8125rem;
		font-weight: 500;
		cursor: pointer;
		min-height: var(--touch-target);
	}

	.footnote-popover__save:hover {
		background: var(--color-accent-hover, #4f46e5);
	}
</style>
