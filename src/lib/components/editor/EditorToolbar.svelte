<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		editor: Editor | null;
		tick: number;
		centered?: boolean;
		onLinkClick: () => void;
		onEmbedClick: () => void;
	}

	// `onEmbedClick` stays in the prop contract (Editor.svelte still passes it) but
	// is intentionally not destructured — embed now lives in the slash menu only,
	// so the toolbar no longer renders an embed button. Keeping the type avoids a
	// parent change; omitting it from the destructure avoids an unused binding.
	let { editor, tick, centered = false, onLinkClick }: Props = $props();

	let toolbarEl = $state<HTMLDivElement>();

	// One dropdown open at a time. Menus are `position: fixed` (coords from the
	// trigger rect) so they escape the toolbar's `overflow` clipping on mobile,
	// while staying DOM children of the toolbar so the focus-guard and the
	// outside-click check still cover them.
	let openMenu = $state<'block' | 'list' | null>(null);
	let menuTop = $state(0);
	let menuLeft = $state(0);
	const MENU_WIDTH = 208;

	function toggleMenu(which: 'block' | 'list', e: MouseEvent) {
		if (openMenu === which) {
			openMenu = null;
			return;
		}
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		menuTop = r.bottom + 4;
		menuLeft = Math.max(8, Math.min(r.left, window.innerWidth - MENU_WIDTH - 8));
		openMenu = which;
	}

	function triggerImagePicker() {
		document.querySelector<HTMLInputElement>('.editor-image-input')?.click();
	}

	type BlockItem = {
		key: string;
		short: string;
		label: () => string;
		active: () => boolean;
		run: () => void;
	};

	const blockItems: BlockItem[] = [
		{
			key: 'paragraph',
			short: '¶',
			label: () => m.editor_bubble_paragraph(),
			active: () => !!editor?.isActive('paragraph'),
			run: () => editor?.chain().focus().setParagraph().run(),
		},
		...([1, 2, 3, 4, 5, 6] as const).map((level) => ({
			key: `h${level}`,
			short: `H${level}`,
			label: () => {
				switch (level) {
					case 1:
						return m.editor_toolbar_heading_1();
					case 2:
						return m.editor_toolbar_heading_2();
					case 3:
						return m.editor_toolbar_heading_3();
					case 4:
						return m.editor_toolbar_heading_4();
					case 5:
						return m.editor_toolbar_heading_5();
					default:
						return m.editor_toolbar_heading_6();
				}
			},
			active: () => !!editor?.isActive('heading', { level }),
			run: () => editor?.chain().focus().toggleHeading({ level }).run(),
		})),
		{
			key: 'code',
			short: '</>',
			label: () => m.editor_toolbar_code_block(),
			active: () => !!editor?.isActive('codeBlock'),
			run: () => editor?.chain().focus().toggleCodeBlock().run(),
		},
	];

	// Compact current-block label for the trigger (language-neutral tokens so the
	// trigger stays narrow; full names live in the menu items).
	const blockLabel = $derived.by(() => {
		void tick;
		if (!editor) return 'Text';
		for (const level of [1, 2, 3, 4, 5, 6] as const) {
			if (editor.isActive('heading', { level })) return `H${level}`;
		}
		if (editor.isActive('codeBlock')) return 'Code';
		return 'Text';
	});

	const anyListActive = $derived.by(() => {
		void tick;
		return (
			!!editor?.isActive('bulletList') ||
			!!editor?.isActive('orderedList') ||
			!!editor?.isActive('taskList')
		);
	});

	function runAndClose(run: () => void) {
		run();
		openMenu = null;
	}

	// Keep the editor selection alive when the toolbar is clicked: suppress the
	// default focus-steal on any button.
	function toolbarPointerDown(e: PointerEvent) {
		if ((e.target as HTMLElement | null)?.closest('button')) e.preventDefault();
	}

	// Close the open menu on outside click, Escape, or any scroll/resize.
	$effect(() => {
		if (!openMenu) return;
		const onPointerDown = (e: PointerEvent) => {
			if (toolbarEl && e.target instanceof Node && toolbarEl.contains(e.target)) return;
			openMenu = null;
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') openMenu = null;
		};
		const onReflow = () => {
			openMenu = null;
		};
		window.addEventListener('pointerdown', onPointerDown, true);
		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('scroll', onReflow, true);
		window.addEventListener('resize', onReflow);
		return () => {
			window.removeEventListener('pointerdown', onPointerDown, true);
			window.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('scroll', onReflow, true);
			window.removeEventListener('resize', onReflow);
		};
	});
</script>

<div
	bind:this={toolbarEl}
	class="toolbar"
	class:toolbar--centered={centered}
	role="toolbar"
	tabindex="-1"
	aria-label={m.editor_toolbar_aria()}
	onpointerdown={toolbarPointerDown}
>
	<button
		class="toolbar-btn"
		onclick={() => editor?.chain().focus().undo().run()}
		disabled={!editor || tick < 0 || !editor.can().undo()}
		title={m.editor_toolbar_undo()}
		aria-label={m.editor_toolbar_undo()}
	>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path
				d="M9 14L4 9l5-5"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
			<path
				d="M4 9h11a5 5 0 0 1 0 10h-3"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	</button>
	<button
		class="toolbar-btn"
		onclick={() => editor?.chain().focus().redo().run()}
		disabled={!editor || tick < 0 || !editor.can().redo()}
		title={m.editor_toolbar_redo()}
		aria-label={m.editor_toolbar_redo()}
	>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path
				d="M15 14l5-5-5-5"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
			<path
				d="M20 9H9a5 5 0 0 0 0 10h3"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<!-- Block-type dropdown (text / headings / code) -->
	<button
		class="toolbar-btn toolbar-btn--dd"
		class:active={openMenu === 'block'}
		onclick={(e) => toggleMenu('block', e)}
		title={m.editor_bubble_turn_into()}
		aria-label={m.editor_bubble_turn_into()}
		aria-haspopup="menu"
		aria-expanded={openMenu === 'block'}
	>
		<span class="toolbar-dd__label">{blockLabel}</span>
		<svg
			width="10"
			height="10"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="3"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="m6 9 6 6 6-6" />
		</svg>
	</button>

	<!-- List dropdown (bullet / numbered / task) -->
	<button
		class="toolbar-btn toolbar-btn--dd"
		class:active={openMenu === 'list' || (tick >= 0 && anyListActive)}
		onclick={(e) => toggleMenu('list', e)}
		title={m.editor_toolbar_bullet_list()}
		aria-label={m.editor_toolbar_bullet_list()}
		aria-haspopup="menu"
		aria-expanded={openMenu === 'list'}
	>
		<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<circle cx="4" cy="6" r="2" /><rect x="8" y="5" width="13" height="2" rx="1" />
			<circle cx="4" cy="12" r="2" /><rect x="8" y="11" width="13" height="2" rx="1" />
			<circle cx="4" cy="18" r="2" /><rect x="8" y="17" width="13" height="2" rx="1" />
		</svg>
		<svg
			width="10"
			height="10"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="3"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="m6 9 6 6 6-6" />
		</svg>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('bold')}
		onclick={() => editor?.chain().focus().toggleBold().run()}
		title={m.editor_toolbar_bold()}
		aria-label={m.editor_toolbar_bold()}
		aria-pressed={tick >= 0 && editor?.isActive('bold')}
	>
		<strong>B</strong>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('italic')}
		onclick={() => editor?.chain().focus().toggleItalic().run()}
		title={m.editor_toolbar_italic()}
		aria-label={m.editor_toolbar_italic()}
		aria-pressed={tick >= 0 && editor?.isActive('italic')}
	>
		<em>I</em>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('underline')}
		onclick={() => editor?.chain().focus().toggleUnderline().run()}
		title={m.editor_toolbar_underline()}
		aria-label={m.editor_toolbar_underline()}
		aria-pressed={tick >= 0 && editor?.isActive('underline')}
	>
		<span style="text-decoration:underline">U</span>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('strike')}
		onclick={() => editor?.chain().focus().toggleStrike().run()}
		title={m.editor_toolbar_strikethrough()}
		aria-label={m.editor_toolbar_strikethrough()}
		aria-pressed={tick >= 0 && editor?.isActive('strike')}
	>
		<s>S</s>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		onclick={triggerImagePicker}
		title={m.editor_toolbar_insert_image()}
		aria-label={m.editor_toolbar_insert_image()}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<rect x="3" y="3" width="18" height="18" rx="2" />
			<circle cx="8.5" cy="8.5" r="1.5" />
			<polyline points="21 15 16 10 5 21" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('link')}
		onclick={() => void onLinkClick()}
		title={m.editor_bubble_link()}
		aria-label={m.editor_bubble_link()}
		aria-pressed={tick >= 0 && editor?.isActive('link')}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
			<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		onclick={() =>
			editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
		title={m.editor_toolbar_insert_table()}
		aria-label={m.editor_toolbar_insert_table()}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.75"
			aria-hidden="true"
		>
			<rect x="3" y="3" width="18" height="18" rx="1" />
			<line x1="3" y1="9" x2="21" y2="9" />
			<line x1="3" y1="15" x2="21" y2="15" />
			<line x1="9" y1="3" x2="9" y2="21" />
			<line x1="15" y1="3" x2="15" y2="21" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		onclick={() => editor?.chain().focus().setHorizontalRule().run()}
		title={m.editor_toolbar_horizontal_rule()}
		aria-label={m.editor_toolbar_horizontal_rule()}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<line x1="3" y1="12" x2="21" y2="12" />
		</svg>
	</button>

	{#if openMenu === 'block'}
		<div
			class="toolbar-menu"
			role="menu"
			aria-label={m.editor_bubble_turn_into()}
			style="top:{menuTop}px;left:{menuLeft}px"
		>
			{#each blockItems as item (item.key)}
				<button
					class="toolbar-menu__item"
					class:active={tick >= 0 && item.active()}
					role="menuitem"
					onclick={() => runAndClose(item.run)}
				>
					<span class="toolbar-menu__icon">{item.short}</span>
					{item.label()}
				</button>
			{/each}
		</div>
	{:else if openMenu === 'list'}
		<div
			class="toolbar-menu"
			role="menu"
			aria-label={m.editor_toolbar_bullet_list()}
			style="top:{menuTop}px;left:{menuLeft}px"
		>
			<button
				class="toolbar-menu__item"
				class:active={tick >= 0 && editor?.isActive('bulletList')}
				role="menuitem"
				onclick={() => runAndClose(() => editor?.chain().focus().toggleBulletList().run())}
			>
				<span class="toolbar-menu__icon" aria-hidden="true">
					<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
						<circle cx="4" cy="6" r="2" /><rect
							x="8"
							y="5"
							width="13"
							height="2"
							rx="1"
						/>
						<circle cx="4" cy="12" r="2" /><rect
							x="8"
							y="11"
							width="13"
							height="2"
							rx="1"
						/>
						<circle cx="4" cy="18" r="2" /><rect
							x="8"
							y="17"
							width="13"
							height="2"
							rx="1"
						/>
					</svg>
				</span>
				{m.editor_toolbar_bullet_list()}
			</button>
			<button
				class="toolbar-menu__item"
				class:active={tick >= 0 && editor?.isActive('orderedList')}
				role="menuitem"
				onclick={() => runAndClose(() => editor?.chain().focus().toggleOrderedList().run())}
			>
				<span class="toolbar-menu__icon" aria-hidden="true">
					<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
						<text x="2" y="8" font-size="8" font-weight="bold">1.</text>
						<rect x="9" y="5" width="12" height="2" rx="1" />
						<text x="2" y="14" font-size="8" font-weight="bold">2.</text>
						<rect x="9" y="11" width="12" height="2" rx="1" />
						<text x="2" y="20" font-size="8" font-weight="bold">3.</text>
						<rect x="9" y="17" width="12" height="2" rx="1" />
					</svg>
				</span>
				{m.editor_toolbar_ordered_list()}
			</button>
			<button
				class="toolbar-menu__item"
				class:active={tick >= 0 && editor?.isActive('taskList')}
				role="menuitem"
				onclick={() => runAndClose(() => editor?.chain().focus().toggleTaskList().run())}
			>
				<span class="toolbar-menu__icon" aria-hidden="true">
					<svg
						width="15"
						height="15"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
					>
						<rect x="3" y="4" width="7" height="7" rx="1" />
						<polyline points="5,7.5 6.5,9 9,6" />
						<rect x="3" y="14" width="7" height="7" rx="1" />
						<line x1="14" y1="7" x2="21" y2="7" />
						<line x1="14" y1="17" x2="21" y2="17" />
					</svg>
				</span>
				{m.editor_toolbar_task_list()}
			</button>
		</div>
	{/if}
</div>

<style>
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		padding: 6px 12px;
		background: var(--bg-surface, #fff);
		flex-shrink: 0;
	}

	.toolbar--centered {
		max-width: var(--content-max-width, 616px);
		margin-left: auto;
		margin-right: auto;
		padding: 6px 0;
		justify-content: center;
	}

	.toolbar-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		padding: 0 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-primary, #1a1a1a);
		font-size: 13px;
		font-family: inherit;
		cursor: pointer;
		transition:
			background 0.1s,
			color 0.1s;
		white-space: nowrap;
		line-height: 1;
	}

	.toolbar-btn--dd {
		gap: 4px;
		padding: 0 10px;
		font-weight: 600;
	}

	.toolbar-dd__label {
		display: inline-block;
		min-width: 20px;
		text-align: center;
	}

	.toolbar-btn:hover:not(:disabled) {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
	}

	.toolbar-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.toolbar-btn.active {
		background: var(--accent-tint, rgba(59, 130, 246, 0.12));
		color: var(--accent, #3b82f6);
	}

	.toolbar-divider {
		display: inline-block;
		width: 1px;
		height: 20px;
		background: var(--border, #e5e7eb);
		margin: 0 4px;
		align-self: center;
		flex-shrink: 0;
	}

	.toolbar-menu {
		position: fixed;
		z-index: 100;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 200px;
		max-height: min(60vh, 420px);
		overflow-y: auto;
		padding: 4px;
		background: var(--bg-elevated, #fff);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 6px;
		box-shadow:
			0 4px 12px rgba(0, 0, 0, 0.1),
			0 1px 3px rgba(0, 0, 0, 0.08);
	}

	.toolbar-menu__item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-height: 36px;
		padding: 6px 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-primary, #1a1a1a);
		font-family: inherit;
		font-size: 13px;
		text-align: left;
		white-space: nowrap;
		cursor: pointer;
		transition: background 0.1s;
	}

	.toolbar-menu__item:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
	}

	.toolbar-menu__item.active {
		background: var(--accent-tint, rgba(59, 130, 246, 0.12));
		color: var(--accent, #3b82f6);
	}

	.toolbar-menu__icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 26px;
		font-size: 11px;
		font-weight: 600;
		opacity: 0.7;
	}

	@media (max-width: 767px) {
		.toolbar {
			flex-wrap: nowrap;
			overflow-x: auto;
			overflow-y: hidden;
			scrollbar-width: none;
			-webkit-overflow-scrolling: touch;
			gap: 1px;
			padding: 4px 8px;
			max-width: 100%;
			box-sizing: border-box;
		}

		.toolbar::-webkit-scrollbar {
			display: none;
		}

		.toolbar--centered {
			max-width: 100%;
			justify-content: flex-start;
		}

		.toolbar-btn {
			min-width: var(--touch-target);
			min-height: var(--touch-target);
			flex-shrink: 0;
		}

		.toolbar-divider {
			flex-shrink: 0;
		}
	}
</style>
