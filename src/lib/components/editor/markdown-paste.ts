/**
 * UX-B: converts block-level Markdown pastes into real editor blocks.
 *
 * Why tiptap-markdown is not enough: its clipboard plugin parses pasted text
 * with `inline: true` hardcoded, so block syntax (headings, lists, fences,
 * tables) stays raw text — and when the copy source also provides a text/html
 * flavor (VS Code, Obsidian, browsers) ProseMirror prefers the HTML path and
 * the markdown parser never runs at all.
 *
 * This extension registers `handlePaste`, reads the text flavor directly, and
 * — only when the text LOOKS like block Markdown — routes it through the same
 * client pipeline the AI panel uses (`markdownToContentNode`: markdown-it →
 * DOMPurify → ```mermaid fences become live MermaidBlock nodes). Everything
 * else falls through to the default paste unchanged, so prose pastes and
 * Word/Google-Docs HTML pastes behave exactly as before.
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { markdownToContentNode } from './ai-insert';
import { sanitizePastedText } from './paste-sanitizer';

/** One regex per block signal — a match means the TYPE is present (not a count). */
const BLOCK_SIGNALS: RegExp[] = [
	/^#{1,6}\s+\S/m, // ATX heading
	/^[ \t]*[-*+]\s+\S/m, // bullet / task list marker
	/^[ \t]*\d{1,3}[.)]\s+\S/m, // ordered list marker
	/^\|[^\n]+\|[ \t]*$/m, // table row
	/^>\s?\S/m, // blockquote
	/!?\[[^\]]+\]\([^)\s]+[^)]*\)/, // link or image syntax
];

const FENCE = /^(?:```|~~~)[^\n]*$/m;

/**
 * Heuristic gate for the paste conversion. Deliberately conservative: a fence
 * alone converts (unambiguous), otherwise at least TWO distinct block-signal
 * types must be present. A lone "# line" or a plain-text list of dashes stays
 * raw — false positives on prose would be far more annoying than having to
 * re-paste. `Shift+Mod+V` bypasses the conversion entirely (see handlePaste).
 */
export function looksLikeMarkdownBlock(text: string): boolean {
	if (!text || !text.includes('\n')) return false;
	if (FENCE.test(text)) return true;
	let types = 0;
	for (const re of BLOCK_SIGNALS) {
		if (re.test(text)) types += 1;
		if (types >= 2) return true;
	}
	return false;
}

export const MarkdownPaste = Extension.create({
	name: 'markdownPaste',

	addProseMirrorPlugins() {
		const { editor } = this;
		return [
			new Plugin({
				key: new PluginKey('markdownPaste'),
				props: {
					handlePaste: (view, event) => {
						// Plain-text paste (Shift+Mod+V) is the user's escape hatch in
						// both directions — never convert it. `view.input.shiftKey` is
						// prosemirror-view's InputState; not in the public typings but
						// stable at runtime. If it ever disappears we degrade to
						// converting (the gate below still applies).
						const input = (view as unknown as { input?: { shiftKey?: boolean } }).input;
						if (input?.shiftKey === true) return false;

						// Same normalisation the default paste path gets via the
						// PasteSanitizer's transformPastedText (raw clipboard read here).
						const raw = event.clipboardData?.getData('text/plain');
						const text = raw ? sanitizePastedText(raw) : '';
						if (!text || !looksLikeMarkdownBlock(text)) return false;

						// Inside a code block a paste must stay raw (no double parsing).
						const { $from } = view.state.selection;
						if ($from.parent.type.spec.code) return false;

						const node = markdownToContentNode(text, editor);
						if (!node) return false;

						event.preventDefault();
						// One chain → one transaction → one undo step.
						editor.chain().focus().insertContent(node).run();
						return true;
					},
				},
			}),
		];
	},
});
