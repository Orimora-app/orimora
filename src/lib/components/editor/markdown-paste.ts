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
import { normalizePastedText } from './paste-sanitizer';

/**
 * One regex per block signal — a match means the TYPE is present (not a
 * count). Bullet and ordered markers are deliberately ONE signal type: plain
 * text mixing dash bullets with a numbered line (meeting notes) must not
 * convert. Blockquote `>` is NOT a signal (email quotes, curl traces). The
 * link/image regex requires a URL-ish target so code like
 * `handlers[event.type](event)` does not count.
 */
const BLOCK_SIGNALS: RegExp[] = [
	/^#{1,6}\s+\S/m, // ATX heading
	/^[ \t]*(?:[-*+]|\d{1,3}[.)])\s+\S/m, // list marker (bullet, task, or ordered)
	/^\|[^\n]+\|[ \t]*$/m, // table row
	/!?\[[^\]]+\]\((?:https?:\/\/|\.{0,2}\/|#|mailto:)[^)]*\)/, // link/image with URL-ish target
];

const FENCE_LINE = /^(?:```|~~~)/;
/** ≥3 `key: value` lines — YAML/config, where `#` comments look like headings. */
const YAML_KEY_LINE = /^\s*[\w.-]+:(?:\s|$)/;

/**
 * Heuristic gate for the paste conversion. Deliberately conservative: a
 * PAIRED fence converts (unambiguous — a single `~~~~~` divider line in plain
 * text must not open a runaway code block), otherwise at least TWO distinct
 * block-signal types are required and YAML/config-shaped text is excluded. A
 * lone "# line" or a plain-text dash list stays raw — false positives on
 * prose/code would be far more annoying than having to re-paste.
 * `Shift+Mod+V` bypasses the conversion entirely (see handlePaste).
 */
export function looksLikeMarkdownBlock(text: string): boolean {
	if (!text || !text.includes('\n')) return false;
	const lines = text.split('\n');
	const fenceLines = lines.filter((l) => FENCE_LINE.test(l)).length;
	if (fenceLines >= 2) return true;
	if (fenceLines === 1) return false; // unpaired fence → divider, not markdown
	// YAML/compose/workflow shape: `# comment` + `- item` would fake 2 signals.
	if (lines.filter((l) => YAML_KEY_LINE.test(l)).length >= 3) return false;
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

						// Unicode/CRLF normalisation only (raw clipboard read here) —
						// the heading-blank-line repair of the default path would
						// inject blank lines into pasted code fences.
						const raw = event.clipboardData?.getData('text/plain');
						const text = raw ? normalizePastedText(raw) : '';
						if (!text || !looksLikeMarkdownBlock(text)) return false;

						// Inside a code block a paste must stay raw (no double parsing).
						const { $from } = view.state.selection;
						if ($from.parent.type.spec.code) return false;

						// No LLM repair heuristics on user pastes (F-1/F-3 of the
						// critic pass): they would eat HTML-leading documents and
						// bare-fence pastes.
						const node = markdownToContentNode(text, editor, { llmHeuristics: false });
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
