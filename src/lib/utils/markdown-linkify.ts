/**
 * Link detection shared by every markdown-it instance in the app.
 *
 * markdown-it 15 (linkify-it 6) only links text that carries a scheme. Orimora
 * keeps linking `www.example.com` and bare domains, as written Markdown and
 * pasted notes rely on it — and all parsers must agree, otherwise the same
 * text links on import but not on paste.
 */

import { Extension } from '@tiptap/core';
import type { MarkdownIt } from 'markdown-it';

/** markdown-it plugin: `md.use(fuzzyLinks)`. */
export function fuzzyLinks(md: MarkdownIt): void {
	md.linkify.set({ fuzzyLink: true });
}

/** Applies {@link fuzzyLinks} to the parser tiptap-markdown builds for the editor. */
export const MarkdownFuzzyLinks = Extension.create({
	name: 'markdownFuzzyLinks',

	addStorage() {
		return { markdown: { parse: { setup: fuzzyLinks } } };
	},
});
