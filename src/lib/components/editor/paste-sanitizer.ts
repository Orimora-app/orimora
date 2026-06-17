import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

/**
 * Zero-width and directional Unicode control characters that
 * AI tools and web UIs frequently inject into clipboard data.
 * These can corrupt ProseMirror's document model or confuse
 * the markdown-it parser used by tiptap-markdown.
 */
const INVISIBLE_CHARS = /[\u200B-\u200F\u2060-\u2064\u202A-\u202E\uFEFF]/gu;

/**
 * Sanitises pasted text before tiptap-markdown's parser processes it.
 *
 * Fixes:
 * - Unicode line/paragraph separators (U+2028, U+2029) normalised to \n
 * - Zero-width and directional control characters stripped
 * - Windows CRLF normalised to LF
 * - ATX headings guaranteed to be followed by a blank line
 *   (prevents "heading eats rest of document" when AI text uses
 *   non-standard line endings)
 */
export const PasteSanitizer = Extension.create({
	name: 'pasteSanitizer',
	priority: 1000,

	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: new PluginKey('pasteSanitizer'),
				props: {
					transformPastedText(text: string): string {
						let s = text;
						s = s.replace(/\u2029/g, '\n\n');
						s = s.replace(/\u2028/g, '\n');
						s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
						s = s.replace(INVISIBLE_CHARS, '');
						s = s.replace(/^(#{1,6}\s+.+)\n(?!\n)/gm, '$1\n\n');
						return s;
					},
					transformPastedHTML(html: string): string {
						return html.replace(INVISIBLE_CHARS, '');
					},
				},
			}),
		];
	},
});
