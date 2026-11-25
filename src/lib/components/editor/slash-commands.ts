import { Extension, type Editor } from '@tiptap/core';
import Suggestion, { type SuggestionOptions } from '@tiptap/suggestion';
import { insertEmbedIntoEditor } from './embed-insert';
import { EMBED_PROVIDERS } from '#lib/utils/embed-url.ts';
import { openAiInlinePrompt } from './slash-ai';
import { openImageGenerationPopup } from './slash-image';
import * as m from '#lib/paraglide/messages.js';
import { logger } from '#lib/logger.ts';

export interface SlashCommand {
	id: string;
	title: string;
	description: string;
	icon: string;
	keywords: string[];
	action: (editor: Editor) => void | Promise<void>;
}

/** Returns the slash command list with titles/descriptions in the current UI language. */
export function getSlashCommands(): SlashCommand[] {
	return [
		// ── AI ────────────────────────────────────────────────────────────────────
		{
			id: 'ai-ask',
			title: m.slash_ai_ask_title(),
			description: m.slash_ai_ask_desc(),
			icon: '✨',
			keywords: ['ai', 'ask', 'ki', 'gpt', 'claude', 'llm', 'frage', 'write'],
			action: (editor) =>
				openAiInlinePrompt(editor, { placeholder: m.slash_ai_ask_placeholder() }),
		},
		{
			id: 'ai-summarize',
			title: m.slash_ai_summarize_title(),
			description: m.slash_ai_summarize_desc(),
			icon: '📋',
			keywords: ['ai', 'summarize', 'zusammenfassen', 'summary', 'tldr'],
			action: (editor) =>
				openAiInlinePrompt(editor, {
					initialPrompt: m.slash_ai_summarize_prompt(),
					autoSubmit: true,
					contextType: 'document',
				}),
		},
		{
			id: 'ai-improve',
			title: m.slash_ai_improve_title(),
			description: m.slash_ai_improve_desc(),
			icon: '✏️',
			keywords: ['ai', 'improve', 'verbessern', 'rewrite', 'überarbeiten', 'fix', 'edit'],
			action: (editor) =>
				openAiInlinePrompt(editor, {
					initialPrompt: m.slash_ai_improve_prompt(),
					contextType: 'document',
				}),
		},
		{
			id: 'ai-translate',
			title: m.slash_ai_translate_title(),
			description: m.slash_ai_translate_desc(),
			icon: '🌐',
			keywords: ['ai', 'translate', 'übersetzen', 'translation', 'language', 'sprache'],
			action: (editor) =>
				openAiInlinePrompt(editor, {
					initialPrompt: m.slash_ai_translate_prompt(),
					placeholder: m.slash_ai_translate_placeholder(),
					contextType: 'document',
				}),
		},
		{
			id: 'ai-continue',
			title: m.slash_ai_continue_title(),
			description: m.slash_ai_continue_desc(),
			icon: '→',
			keywords: ['ai', 'continue', 'weiterschreiben', 'extend', 'complete'],
			action: (editor) =>
				openAiInlinePrompt(editor, {
					initialPrompt: m.slash_ai_continue_prompt(),
					autoSubmit: true,
					contextType: 'document',
				}),
		},
		{
			id: 'ai-image',
			title: m.slash_image_title(),
			description: m.slash_image_description(),
			icon: '🖼️',
			keywords: [
				'ai',
				'image',
				'bild',
				'generate',
				'generieren',
				'photo',
				'foto',
				'draw',
				'zeichnen',
				'gpt-image',
			],
			action: (editor) => openImageGenerationPopup(editor),
		},

		// ── Text ──────────────────────────────────────────────────────────────────
		{
			id: 'heading1',
			title: 'Heading 1',
			description: 'Big section heading',
			icon: 'H1',
			keywords: ['h1', 'heading', 'title', 'large'],
			action: (e) => e.chain().focus().toggleHeading({ level: 1 }).run(),
		},
		{
			id: 'heading2',
			title: 'Heading 2',
			description: 'Medium section heading',
			icon: 'H2',
			keywords: ['h2', 'heading', 'subtitle'],
			action: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
		},
		{
			id: 'heading3',
			title: 'Heading 3',
			description: 'Small section heading',
			icon: 'H3',
			keywords: ['h3', 'heading', 'subheading'],
			action: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
		},
		{
			id: 'heading4',
			title: 'Heading 4',
			description: 'Minor section heading (not in TOC or toolbar)',
			icon: 'H4',
			keywords: ['h4', 'heading'],
			action: (e) => e.chain().focus().toggleHeading({ level: 4 }).run(),
		},
		{
			id: 'heading5',
			title: 'Heading 5',
			description: 'Subordinate heading (not in TOC or toolbar)',
			icon: 'H5',
			keywords: ['h5', 'heading'],
			action: (e) => e.chain().focus().toggleHeading({ level: 5 }).run(),
		},
		{
			id: 'heading6',
			title: 'Heading 6',
			description: 'Smallest heading (not in TOC or toolbar)',
			icon: 'H6',
			keywords: ['h6', 'heading'],
			action: (e) => e.chain().focus().toggleHeading({ level: 6 }).run(),
		},
		{
			id: 'paragraph',
			title: 'Paragraph',
			description: 'Normal text',
			icon: '¶',
			keywords: ['p', 'paragraph', 'text', 'normal'],
			action: (e) => e.chain().focus().setParagraph().run(),
		},

		// ── Lists ─────────────────────────────────────────────────────────────────
		{
			id: 'bullet-list',
			title: 'Bullet List',
			description: 'Unordered list',
			icon: '•—',
			keywords: ['ul', 'bullet', 'list', 'unordered'],
			action: (e) => e.chain().focus().toggleBulletList().run(),
		},
		{
			id: 'ordered-list',
			title: 'Numbered List',
			description: 'Ordered list',
			icon: '1.',
			keywords: ['ol', 'numbered', 'ordered', 'list'],
			action: (e) => e.chain().focus().toggleOrderedList().run(),
		},
		{
			id: 'task-list',
			title: 'Task List',
			description: 'Checklist with checkboxes',
			icon: '☑',
			keywords: ['todo', 'task', 'checklist', 'checkbox'],
			action: (e) => e.chain().focus().toggleTaskList().run(),
		},

		// ── Callouts ──────────────────────────────────────────────────────────────
		{
			id: 'callout-info',
			title: 'Info Callout',
			description: 'Blue information box',
			icon: 'ℹ️',
			keywords: ['callout', 'info', 'note', 'box', 'hint'],
			action: (e) => e.chain().focus().setCallout('info').run(),
		},
		{
			id: 'callout-warning',
			title: 'Warning Callout',
			description: 'Yellow warning box',
			icon: '⚠️',
			keywords: ['callout', 'warning', 'attention', 'caution'],
			action: (e) => e.chain().focus().setCallout('warning').run(),
		},
		{
			id: 'callout-danger',
			title: 'Danger Callout',
			description: 'Red danger box',
			icon: '🚫',
			keywords: ['callout', 'danger', 'error', 'critical'],
			action: (e) => e.chain().focus().setCallout('danger').run(),
		},
		{
			id: 'callout-success',
			title: 'Success Callout',
			description: 'Green success box',
			icon: '✅',
			keywords: ['callout', 'success', 'tip', 'done'],
			action: (e) => e.chain().focus().setCallout('success').run(),
		},
		{
			id: 'callout-note',
			title: 'Note Callout',
			description: 'Neutral note box',
			icon: '📝',
			keywords: ['callout', 'note', 'remark'],
			action: (e) => e.chain().focus().setCallout('note').run(),
		},

		// ── Blocks ────────────────────────────────────────────────────────────────
		{
			id: 'blockquote',
			title: 'Quote',
			description: 'Blockquote',
			icon: '❝',
			keywords: ['quote', 'blockquote', 'cite'],
			action: (e) => e.chain().focus().toggleBlockquote().run(),
		},
		{
			id: 'code-block',
			title: 'Code Block',
			description: 'Syntax-highlighted code',
			icon: '</>',
			keywords: ['code', 'pre', 'codeblock', 'snippet'],
			action: (e) => e.chain().focus().toggleCodeBlock().run(),
		},
		{
			id: 'table',
			title: 'Table',
			description: '3×3 table',
			icon: '⊞',
			keywords: ['table', 'grid'],
			action: (e) =>
				e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
		},
		{
			id: 'footnote',
			title: 'Footnote',
			description: 'Insert a numbered footnote reference',
			icon: '¹',
			keywords: ['footnote', 'fn', 'note', 'reference', 'endnote', 'fussnote'],
			action: (e) => e.chain().focus().insertFootnote('').run(),
		},
		{
			id: 'divider',
			title: 'Divider',
			description: 'Horizontal rule',
			icon: '—',
			keywords: ['hr', 'divider', 'separator', 'rule'],
			action: (e) => e.chain().focus().setHorizontalRule().run(),
		},
		{
			id: 'image',
			title: 'Image',
			description: 'Upload or embed an image',
			icon: '🖼',
			keywords: ['image', 'photo', 'picture', 'upload', 'img'],
			action: () => {
				// Trigger a file picker – the Editor component owns the <input>
				// We dispatch a custom event that Editor.svelte listens to
				const input = document.querySelector<HTMLInputElement>('.editor-image-input');
				input?.click();
			},
		},
		{
			id: 'embed',
			title: 'Embed',
			description: 'YouTube, Loom, Miro, Spotify, Figma, Canva, Google Docs…',
			icon: '▶',
			keywords: ['embed', 'video', 'iframe', 'slides', ...EMBED_PROVIDERS],
			action: (editor) => insertEmbedIntoEditor(editor),
		},
		{
			id: 'mermaid',
			title: 'Mermaid diagram',
			description: 'Flowchart, sequence, Gantt…',
			icon: '〰',
			keywords: ['mermaid', 'diagram', 'flowchart', 'chart', 'sequence'],
			action: (editor) => {
				editor.chain().focus().insertMermaidBlock().run();
			},
		},
		{
			id: 'math-inline',
			title: 'Inline math',
			description: 'In-line LaTeX formula — click to edit (KaTeX)',
			icon: '∑',
			keywords: ['math', 'latex', 'katex', 'formula', 'equation'],
			action: (editor) => {
				editor.chain().focus().insertInlineMath({ latex: 'x^2' }).run();
			},
		},
		{
			id: 'math-block',
			title: 'Block math',
			description: 'Displayed LaTeX equation — click to edit (KaTeX)',
			icon: '∫',
			keywords: ['math', 'latex', 'katex', 'equation', 'display'],
			action: (editor) => {
				editor.chain().focus().insertBlockMath({ latex: '\\sum_{i=1}^{n} i' }).run();
			},
		},
	]; // end getSlashCommands()
}

// ─── Suggestion popup (pure DOM, no framework dep) ───────────────────────────

function createSuggestionPopup(
	commands: SlashCommand[],
	onSelect: (cmd: SlashCommand) => void,
	_onClose: () => void
): { el: HTMLElement; update: (cmds: SlashCommand[], idx: number) => void; destroy: () => void } {
	const el = document.createElement('div');
	el.className = 'slash-menu';
	el.setAttribute('role', 'listbox');
	el.setAttribute('aria-label', m.slash_menu_aria_label());

	let currentCommands = commands;
	let selectedIndex = 0;

	function render() {
		el.innerHTML = '';

		if (currentCommands.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'slash-menu__empty';
			empty.textContent = m.slash_menu_no_results();
			el.appendChild(empty);
			return;
		}

		currentCommands.forEach((cmd, i) => {
			const item = document.createElement('button');
			item.className =
				'slash-menu__item' + (i === selectedIndex ? ' slash-menu__item--active' : '');
			item.setAttribute('role', 'option');
			item.setAttribute('aria-selected', String(i === selectedIndex));
			item.setAttribute('type', 'button');

			const icon = document.createElement('span');
			icon.className = 'slash-menu__icon';
			icon.setAttribute('aria-hidden', 'true');
			icon.textContent = cmd.icon;

			const text = document.createElement('span');
			text.className = 'slash-menu__text';

			const title = document.createElement('span');
			title.className = 'slash-menu__title';
			title.textContent = cmd.title;

			const desc = document.createElement('span');
			desc.className = 'slash-menu__desc';
			desc.textContent = cmd.description;

			text.appendChild(title);
			text.appendChild(desc);
			item.appendChild(icon);
			item.appendChild(text);

			item.addEventListener('mousedown', (e) => {
				e.preventDefault();
				onSelect(cmd);
			});

			el.appendChild(item);
		});
	}

	render();

	return {
		el,
		update(cmds: SlashCommand[], idx: number) {
			currentCommands = cmds;
			selectedIndex = idx;
			render();
			// Scroll active item into view
			const active = el.querySelector('.slash-menu__item--active') as HTMLElement | null;
			active?.scrollIntoView({ block: 'nearest' });
		},
		destroy() {
			el.remove();
		},
	};
}

// ─── Extension ────────────────────────────────────────────────────────────────

export const SlashCommands = Extension.create({
	name: 'slashCommands',

	addOptions() {
		return {
			suggestion: {
				char: '/',
				startOfLine: false,
				allowedPrefixes: [' '],
				command: ({
					editor,
					range,
					props,
				}: {
					editor: Editor;
					range: { from: number; to: number };
					props: SlashCommand;
				}) => {
					editor.chain().focus().deleteRange(range).run();
					setTimeout(() => {
						void Promise.resolve(props.action(editor)).catch((err: unknown) => {
							logger.error('Slash command action failed', {
								commandId: props.id,
								error: err instanceof Error ? err.message : String(err),
							});
						});
					}, 0);
				},
			} satisfies Partial<SuggestionOptions>,
		};
	},

	addProseMirrorPlugins() {
		return [
			Suggestion({
				editor: this.editor,
				...this.options.suggestion,

				items: ({ query }: { query: string }) => {
					if (!query) return getSlashCommands();
					const q = query.toLowerCase();
					return getSlashCommands()
						.filter(
							(cmd) =>
								cmd.title.toLowerCase().includes(q) ||
								cmd.keywords.some((k) => k.includes(q))
						)
						.slice(0, 10);
				},

				render: () => {
					let popup: ReturnType<typeof createSuggestionPopup> | null = null;
					let selectedIndex = 0;
					let currentItems: SlashCommand[] = [];
					// The TipTap suggestion `command` closes over the trigger RANGE captured
					// when its props were created. That range grows as the user types after
					// `/` (onStart sees just `/`, each onUpdate sees `/me`, `/mer`, …). The
					// popup must always call the LATEST command, otherwise selecting an item
					// deletes only `/` and leaves the typed query behind. Refreshed in both
					// onStart and onUpdate.
					let currentCommand: (p: SlashCommand) => void = () => {};

					const getSelectedCommand = () => currentItems[selectedIndex] ?? null;

					return {
						onStart: (props: {
							items: SlashCommand[];
							clientRect?: (() => DOMRect | null) | null;
							command: (p: SlashCommand) => void;
						}) => {
							currentItems = props.items;
							currentCommand = props.command;
							selectedIndex = 0;

							popup = createSuggestionPopup(
								currentItems,
								(cmd) => currentCommand(cmd),
								() => {}
							);

							document.body.appendChild(popup.el);
							positionPopup(popup.el, props.clientRect?.());
						},

						onUpdate: (props: {
							items: SlashCommand[];
							clientRect?: (() => DOMRect | null) | null;
							command: (p: SlashCommand) => void;
						}) => {
							currentItems = props.items;
							currentCommand = props.command;
							selectedIndex = Math.min(
								selectedIndex,
								Math.max(0, currentItems.length - 1)
							);
							popup?.update(currentItems, selectedIndex);
							positionPopup(popup?.el, props.clientRect?.());
						},

						onKeyDown: ({ event }: { event: KeyboardEvent }) => {
							if (event.key === 'ArrowDown') {
								selectedIndex =
									(selectedIndex + 1) % Math.max(1, currentItems.length);
								popup?.update(currentItems, selectedIndex);
								return true;
							}
							if (event.key === 'ArrowUp') {
								selectedIndex =
									(selectedIndex - 1 + Math.max(1, currentItems.length)) %
									Math.max(1, currentItems.length);
								popup?.update(currentItems, selectedIndex);
								return true;
							}
							if (event.key === 'Enter' || event.key === 'Tab') {
								const cmd = getSelectedCommand();
								if (cmd) {
									// trigger command via clicking the active item
									const activeEl = popup?.el.querySelector(
										'.slash-menu__item--active'
									) as HTMLElement | null;
									activeEl?.dispatchEvent(
										new MouseEvent('mousedown', { bubbles: true })
									);
								}
								return true;
							}
							if (event.key === 'Escape') {
								popup?.destroy();
								popup = null;
								return true;
							}
							return false;
						},

						onExit: () => {
							popup?.destroy();
							popup = null;
						},
					};
				},
			}),
		];
	},
});

function positionPopup(el: HTMLElement | null | undefined, rect: DOMRect | null | undefined) {
	if (!el || !rect) return;

	const MARGIN = 8;
	const vpHeight = window.innerHeight;
	const vpWidth = window.innerWidth;

	let top = rect.bottom + window.scrollY + MARGIN;
	let left = rect.left + window.scrollX;

	// Flip up if not enough space below
	if (rect.bottom + 300 > vpHeight) {
		top = rect.top + window.scrollY - MARGIN - el.offsetHeight;
	}

	// Clamp to viewport width
	if (left + 280 > vpWidth) {
		left = vpWidth - 280 - MARGIN;
	}

	el.style.top = `${top}px`;
	el.style.left = `${left}px`;
}
