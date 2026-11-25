import { Node, mergeAttributes, type CommandProps } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

interface MarkdownStorage {
	getMarkdown: () => string;
}

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		footnote: {
			/** Insert a footnote at the current cursor position. */
			insertFootnote: (content?: string) => ReturnType;
			/** Update the content of an existing footnote by node position. */
			updateFootnote: (pos: number, content: string) => ReturnType;
		};
	}
}

export interface FootnoteClickEvent {
	pos: number;
	content: string;
	id: string;
}

/**
 * Inline atomic TipTap node for footnotes.
 *
 * Each footnote stores its text as the `content` attribute (plain text, v1).
 * Auto-numbering is driven by CSS counters so no JS recomputation is needed.
 *
 * Markdown export: `[^N]` inline references + `[^N]: text` definitions appended
 * at the end of the document (via the `onCreate` hook patching `getMarkdown`).
 */
export const FootnoteExtension = Node.create({
	name: 'footnote',
	group: 'inline',
	inline: true,
	atom: true,
	selectable: true,

	addAttributes() {
		return {
			content: {
				default: '',
				parseHTML: (el) => el.getAttribute('data-content') ?? '',
				renderHTML: (attrs) => ({ 'data-content': attrs.content }),
			},
			id: {
				default: () => crypto.randomUUID(),
				parseHTML: (el) => el.getAttribute('data-id') ?? crypto.randomUUID(),
				renderHTML: (attrs) => ({ 'data-id': attrs.id }),
			},
		};
	},

	parseHTML() {
		return [{ tag: 'span[data-type="footnote"]' }];
	},

	renderHTML({ HTMLAttributes }) {
		return [
			'span',
			mergeAttributes(HTMLAttributes, {
				'data-type': 'footnote',
				class: 'footnote-ref',
				role: 'doc-noteref',
				tabindex: '0',
				'aria-label': 'Footnote',
			}),
		];
	},

	addCommands() {
		return {
			insertFootnote:
				(content = '') =>
				({ tr, dispatch, state }: CommandProps) => {
					const node = this.type.create({ content, id: crypto.randomUUID() });
					if (dispatch) {
						tr.insert(state.selection.from, node);
					}
					return true;
				},
			updateFootnote:
				(pos: number, content: string) =>
				({ tr, dispatch }: CommandProps) => {
					if (dispatch) {
						tr.setNodeAttribute(pos, 'content', content);
					}
					return true;
				},
		};
	},

	addKeyboardShortcuts() {
		return {
			// Open popover when footnote is focused
			Enter: ({ editor }) => {
				const { selection } = editor.state;
				const node = editor.state.doc.nodeAt(selection.from);
				if (node?.type.name === 'footnote') {
					this.storage.onClickFootnote?.({
						pos: selection.from,
						content: node.attrs.content as string,
						id: node.attrs.id as string,
					});
					return true;
				}
				return false;
			},
		};
	},

	addStorage() {
		return {
			/**
			 * Set this callback in the editor component to receive click events.
			 * Signature: (event: FootnoteClickEvent) => void
			 */
			onClickFootnote: null as ((e: FootnoteClickEvent) => void) | null,

			markdown: {
				/**
				 * Writes `[^N]` inline. N is the sequential position of this footnote
				 * in document order (tracked via the custom `_footnoteCount` field on state).
				 */
				serialize(
					state: { out: string; _footnoteCount?: number },
					_node: { attrs: { content: string } }
				) {
					state._footnoteCount = (state._footnoteCount ?? 0) + 1;
					state.out += `[^${state._footnoteCount}]`;
				},

				parse: {
					// Server-side Markdown → footnote-node parsing (the path MCP and
					// import use) is handled in `#lib/utils/markdown.ts` via
					// `markdown-it-footnote` + `normalizeFootnotesInDom`, which reshapes
					// the rendered `<sup>`/`<section>` HTML into this node's
					// `span[data-type="footnote"]` shape. The in-editor tiptap-markdown
					// paste path is not wired here yet (rare; editor docs load as JSON).
				},
			},
		};
	},

	/**
	 * After the editor is created, patch `editor.storage.markdown.getMarkdown` to
	 * append footnote definitions at the end of the serialized markdown.
	 *
	 * This avoids extending the built-in `doc` node (which would cause a duplicate
	 * extension name warning from TipTap).
	 */
	onCreate() {
		const editor = this.editor;
		// editor.storage.markdown is set by tiptap-markdown's onBeforeCreate hook
		// which runs before onCreate, so it is guaranteed to exist here.
		const mdStorage = (editor.storage as unknown as Record<string, MarkdownStorage | undefined>)
			.markdown;
		if (!mdStorage) return;
		const original = mdStorage.getMarkdown;

		mdStorage.getMarkdown = () => {
			const base = original();

			// Traverse document in the same depth-first order used by the serializer
			// to reconstruct footnote definitions with matching sequence numbers.
			const footnotes: Array<{ num: number; content: string }> = [];
			let num = 0;
			editor.state.doc.descendants((node) => {
				if (node.type.name === 'footnote') {
					num++;
					footnotes.push({ num, content: node.attrs.content as string });
				}
				return true;
			});

			if (!footnotes.length) return base;

			const defs = footnotes.map((fn) => `[^${fn.num}]: ${fn.content}`).join('\n');
			return base.trimEnd() + '\n\n' + defs + '\n';
		};
	},

	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: new PluginKey('footnote-interaction'),
				props: {
					handleClick: (view, _pos, event) => {
						const target = event.target as HTMLElement;
						const el = target.closest(
							'span[data-type="footnote"]'
						) as HTMLElement | null;
						if (!el) return false;

						// Find the ProseMirror position of the clicked footnote element
						const domPos = view.posAtDOM(el, 0);
						const node = view.state.doc.nodeAt(domPos);
						if (node?.type.name !== 'footnote') return false;

						this.storage.onClickFootnote?.({
							pos: domPos,
							content: node.attrs.content as string,
							id: node.attrs.id as string,
						});
						return true;
					},
				},
			}),
		];
	},
});
