<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import katex from 'katex';
	import { ensureKatexCss } from './katex-css';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		/** Current LaTeX source of the math node being edited */
		latex: string;
		/** Whether this is a block (display) or inline formula */
		type: 'inline' | 'block';
		/** Pixel offset from the left edge of the editor container */
		x: number;
		/** Pixel offset from the top edge of the editor container */
		y: number;
		/** Called when the user confirms the edit (Enter, save button, or blur) */
		onsave: (latex: string) => void;
		/** Called when the popover should be closed without saving */
		onclose: () => void;
	}

	let { latex, type, x, y, onsave, onclose }: Props = $props();

	let draft = $state(untrack(() => latex));
	let inputEl = $state<HTMLTextAreaElement | null>(null);
	let cssReady = $state(false);

	onMount(() => {
		// The preview needs KaTeX's stylesheet; load it lazily like the editor does.
		void ensureKatexCss().then(() => (cssReady = true));
		inputEl?.focus();
		inputEl?.select();
	});

	/**
	 * Render the draft to HTML with KaTeX. `throwOnError: true` lets us detect an
	 * invalid formula and show a hint instead of KaTeX's red error markup. Output
	 * is KaTeX-generated (trust disabled) — safe for {@html}, same as the node view.
	 */
	const preview = $derived.by((): { html: string } | { error: true } | null => {
		const src = draft.trim();
		if (!src) return null;
		try {
			return {
				html: katex.renderToString(src, {
					throwOnError: true,
					displayMode: type === 'block',
				}),
			};
		} catch {
			return { error: true };
		}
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
			if (document.activeElement?.closest('.math-popover') === null) {
				onsave(draft.trim());
			}
		}, 150);
	}
</script>

<div
	class="math-popover"
	style="left: {x}px; top: {y}px"
	role="dialog"
	aria-label={m.math_edit_label()}
>
	<div class="math-popover__header">
		<span class="math-popover__label">
			{type === 'block' ? m.math_block_label() : m.math_inline_label()}
		</span>
		<button
			type="button"
			class="math-popover__close"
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
		class="math-popover__input"
		rows={3}
		spellcheck="false"
		autocapitalize="off"
		placeholder={m.math_placeholder()}
		onkeydown={onKeydown}
		onblur={onBlur}></textarea>
	<div class="math-popover__preview" aria-live="polite">
		<span class="math-popover__preview-label">{m.math_preview_label()}</span>
		{#if preview === null}
			<span class="math-popover__hint">{m.math_empty_hint()}</span>
		{:else if 'error' in preview}
			<span class="math-popover__hint math-popover__hint--error">
				{m.math_invalid_hint()}
			</span>
		{:else if cssReady}
			<div class="math-popover__rendered" class:block={type === 'block'}>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -->
				{@html preview.html}
			</div>
		{/if}
	</div>
	<div class="math-popover__footer">
		<span class="math-popover__hint">{m.math_keyboard_hint()}</span>
		<button type="button" class="math-popover__save" onclick={() => onsave(draft.trim())}>
			{m.save()}
		</button>
	</div>
</div>

<style>
	.math-popover {
		position: absolute;
		z-index: 200;
		width: 360px;
		background: var(--color-surface, #fff);
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 10px);
		box-shadow:
			0 8px 32px rgba(0, 0, 0, 0.12),
			0 2px 8px rgba(0, 0, 0, 0.08);
		transform: translateY(calc(-100% - 10px));
		max-width: min(360px, calc(100vw - 24px));
	}

	.math-popover__header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 12px 6px;
		border-bottom: 1px solid var(--color-border, #e5e7eb);
	}

	.math-popover__label {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-secondary, #6b7280);
	}

	.math-popover__close {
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

	.math-popover__close:hover {
		background: var(--color-bg-secondary, #f3f4f6);
		color: var(--color-text, #111);
	}

	.math-popover__input {
		display: block;
		width: 100%;
		padding: 10px 12px;
		border: none;
		border-bottom: 1px solid var(--color-border, #e5e7eb);
		background: transparent;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.8125rem;
		line-height: 1.5;
		color: var(--color-text, #111);
		resize: vertical;
		outline: none;
		box-sizing: border-box;
	}

	.math-popover__input::placeholder {
		color: var(--color-text-tertiary, #9ca3af);
		font-family: var(--font-mono, ui-monospace, monospace);
	}

	.math-popover__preview {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 12px;
		border-bottom: 1px solid var(--color-border, #e5e7eb);
		min-height: 48px;
		max-height: 180px;
		overflow: auto;
	}

	.math-popover__preview-label {
		font-size: 0.6875rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary, #9ca3af);
	}

	.math-popover__rendered {
		color: var(--color-text, #111);
		font-size: 1rem;
		overflow-x: auto;
	}

	.math-popover__rendered.block {
		text-align: center;
	}

	.math-popover__hint {
		font-size: 0.6875rem;
		color: var(--color-text-tertiary, #9ca3af);
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.math-popover__hint--error {
		color: var(--color-danger, #ff476f);
	}

	.math-popover__footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 6px 10px 8px;
		gap: 8px;
	}

	.math-popover__save {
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

	.math-popover__save:hover {
		background: var(--color-accent-hover, #4f46e5);
	}
</style>
