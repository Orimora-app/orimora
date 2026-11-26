import { fuzzyLinks } from '#lib/utils/markdown-linkify.ts';

export interface RevisionMarkdownRenderer {
	render: (source: string) => string;
}

let renderer: RevisionMarkdownRenderer | null = null;

/** Markdown renderer for the revision diff. markdown-it loads on first use only. */
export async function getRevisionMarkdown(): Promise<RevisionMarkdownRenderer> {
	if (renderer) return renderer;
	const MarkdownIt = (await import('markdown-it')).default;
	renderer = new MarkdownIt({ html: false, linkify: true, typographer: true }).use(fuzzyLinks);
	return renderer;
}
