<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import * as m from '$lib/paraglide/messages.js';

	interface TocEntry {
		/** Stable ID built from heading level-counters + slug */
		id: string;
		level: 1 | 2 | 3;
		text: string;
		/** ProseMirror document position (start of the heading node) */
		pos: number;
	}

	interface Props {
		editor: Editor | null;
	}

	let { editor }: Props = $props();

	let entries: TocEntry[] = $state([]);
	let activeId: string = $state('');

	// ─── Build TOC from editor doc ────────────────────────────────────────────

	function buildToc(e: Editor): TocEntry[] {
		const result: TocEntry[] = [];
		const counters: number[] = [0, 0, 0];

		e.state.doc.forEach((node, offset) => {
			if (node.type.name !== 'heading') return;

			const raw = node.attrs.level as number;
			if (raw < 1 || raw > 3) return;

			const level = raw as 1 | 2 | 3;
			counters[level - 1] = (counters[level - 1] ?? 0) + 1;
			for (let i = level; i < counters.length; i++) counters[i] = 0;

			const slug =
				node.textContent
					.toLowerCase()
					.replace(/[^a-z0-9\s-]/g, '')
					.trim()
					.replace(/\s+/g, '-') || 'heading';

			const id = `h-${counters.slice(0, level).join('.')}-${slug}`;
			result.push({ id, level, text: node.textContent, pos: offset });
		});

		return result;
	}

	// ─── IntersectionObserver: track which heading is in view ─────────────────

	let observer: IntersectionObserver | null = null;
	/** Maps each heading DOM element's dataset.tocId to its entry id */
	const headingDomMap = new Map<Element, string>();

	function teardownObserver() {
		observer?.disconnect();
		observer = null;
		headingDomMap.clear();
	}

	function setupObserver(newEntries: TocEntry[]) {
		teardownObserver();
		if (!editor || newEntries.length === 0) return;

		const { view } = editor;
		const editorScrollEl = view.dom.closest('.editor-content') ?? view.dom.parentElement;

		observer = new IntersectionObserver(
			(records) => {
				// Find the topmost visible heading
				const visible = records
					.filter((r) => r.isIntersecting)
					.map((r) => headingDomMap.get(r.target))
					.filter((id): id is string => id !== undefined);

				const first = visible[0];
				if (first) activeId = first;
			},
			{
				root: editorScrollEl,
				// Fire when at least 10% of a heading enters/leaves
				threshold: 0.1,
				rootMargin: '-48px 0px -60% 0px',
			}
		);

		for (const entry of newEntries) {
			try {
				const domAtPos = view.domAtPos(entry.pos + 1);
				let el: Element | null =
					domAtPos.node instanceof Element
						? (domAtPos.node as Element)
						: (domAtPos.node.parentElement as Element | null);

				// Walk up until we find the heading element
				while (
					el &&
					el.tagName !== 'H1' &&
					el.tagName !== 'H2' &&
					el.tagName !== 'H3' &&
					el !== view.dom
				) {
					el = el.parentElement;
				}

				if (el && el !== view.dom) {
					headingDomMap.set(el, entry.id);
					observer.observe(el);
				}
			} catch {
				// domAtPos can throw if doc was modified between buildToc and here
			}
		}
	}

	// ─── Reactive updates ────────────────────────────────────────────────────

	$effect(() => {
		if (!editor) return;

		const handleUpdate = () => {
			const newEntries = buildToc(editor!);
			entries = newEntries;
			// Re-attach observer after each update (headings may have moved)
			setupObserver(newEntries);
		};

		handleUpdate();
		editor.on('update', handleUpdate);

		return () => {
			editor?.off('update', handleUpdate);
			teardownObserver();
		};
	});

	onDestroy(teardownObserver);

	// ─── Click: scroll to heading via real DOM ───────────────────────────────

	function scrollToHeading(entry: TocEntry) {
		if (!editor) return;

		try {
			const { view } = editor;
			const domAtPos = view.domAtPos(entry.pos + 1);

			let el: Element | null =
				domAtPos.node instanceof Element
					? (domAtPos.node as Element)
					: (domAtPos.node.parentElement as Element | null);

			while (
				el &&
				el.tagName !== 'H1' &&
				el.tagName !== 'H2' &&
				el.tagName !== 'H3' &&
				el !== view.dom
			) {
				el = el.parentElement;
			}

			if (el && el !== view.dom) {
				el.scrollIntoView({ behavior: 'smooth', block: 'start' });
			} else {
				// Fallback: ProseMirror internal scroll
				editor.commands.setTextSelection(entry.pos + 1);
				editor.commands.scrollIntoView();
			}
		} catch {
			editor.commands.setTextSelection(entry.pos + 1);
			editor.commands.scrollIntoView();
		}

		activeId = entry.id;
	}
</script>

{#if entries.length === 0}
	<div class="toc toc--empty" role="status">
		<p class="toc__label">{m.toc_on_this_page()}</p>
		<p class="toc__empty-msg">{m.toc_empty()}</p>
	</div>
{:else}
	<nav class="toc" aria-label={m.toc_nav_label()}>
		<p class="toc__label">{m.toc_on_this_page()}</p>
		<ol class="toc__list" role="list">
			{#each entries as entry (entry.id)}
				<li class="toc__item" data-level={entry.level}>
					<button
						class="toc__link"
						class:is-active={activeId === entry.id}
						class:is-h1={entry.level === 1}
						class:is-h2={entry.level === 2}
						class:is-h3={entry.level === 3}
						onclick={() => scrollToHeading(entry)}
						title={entry.text}
						type="button"
					>
						{entry.text}
					</button>
				</li>
			{/each}
		</ol>
	</nav>
{/if}

<style>
	.toc {
		padding: 20px 0 32px;
	}

	/* ── Label ── */
	.toc__label {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--color-text-tertiary, var(--text-secondary, #6b7280));
		margin: 0 0 10px;
		padding: 0 16px;
	}

	.toc--empty {
		padding: 20px 0 24px;
	}

	.toc__empty-msg {
		margin: 0;
		padding: 0 16px;
		font-size: var(--text-sm, 13px);
		line-height: 1.5;
		color: var(--color-text-secondary, var(--text-secondary, #6b7280));
	}

	/* ── List ── */
	.toc__list {
		list-style: none;
		margin: 0;
		padding: 0;
		/* Left indicator track */
		border-left: 2px solid var(--color-border, var(--border, #e5e7eb));
		margin-left: 16px;
	}

	.toc__item {
		margin: 0;
	}

	/* ── Link base ── */
	.toc__link {
		display: block;
		width: 100%;
		border: none;
		border-left: 2px solid transparent;
		margin-left: -2px; /* overlap the track border */
		background: transparent;
		text-align: left;
		cursor: pointer;
		border-radius: 0 4px 4px 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		transition:
			color 0.12s,
			border-color 0.12s,
			background 0.12s;
		font-family: inherit;

		/* H1 – primary */
		&.is-h1 {
			font-size: 13px;
			font-weight: 500;
			line-height: 1.6;
			padding: 6px 10px 6px 10px;
			color: var(--color-text, var(--text-primary, #1a1a1a));
		}

		/* H2 – secondary */
		&.is-h2 {
			font-size: 12.5px;
			font-weight: 400;
			line-height: 1.6;
			padding: 5px 10px 5px 20px;
			color: var(--color-text-secondary, var(--text-secondary, #5a6475));
		}

		/* H3 – tertiary */
		&.is-h3 {
			font-size: 12px;
			font-weight: 400;
			line-height: 1.5;
			padding: 4px 10px 4px 30px;
			color: var(--color-text-tertiary, var(--text-tertiary, #9ca3af));
		}
	}

	/* ── Hover ── */
	.toc__link:hover {
		background: var(--color-bg-secondary, var(--bg-hover, rgba(0, 0, 0, 0.04)));

		&.is-h1 {
			color: var(--color-text, var(--text-primary, #1a1a1a));
		}
		&.is-h2 {
			color: var(--color-text, var(--text-primary, #1a1a1a));
		}
		&.is-h3 {
			color: var(--color-text-secondary, var(--text-secondary, #5a6475));
		}
	}

	/* ── Active ── */
	.toc__link.is-active {
		border-left-color: var(--color-accent, var(--accent, #3b82f6));
		background: var(--color-accent-subtle, var(--accent-tint, rgba(59, 130, 246, 0.06)));
		color: var(--color-accent, var(--accent, #3b82f6)) !important;
		font-weight: 500;
	}

	/* ── Dark mode adjustments ── */
	:global([data-theme='dark']) .toc__list {
		border-left-color: var(--color-border, var(--border, rgba(255, 255, 255, 0.1)));
	}

	:global([data-theme='dark']) .toc__link {
		&.is-h2 {
			color: var(--color-text-secondary, var(--text-secondary, #9ca3af));
		}
		&.is-h3 {
			color: var(--color-text-tertiary, var(--text-tertiary, #6b7280));
		}
	}
</style>
