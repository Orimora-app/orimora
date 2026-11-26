/**
 * Markdown ↔ TipTap JSON (server and shared schema).
 *
 * TipTap `generateJSON` expects HTML, not Markdown. We mirror the pipeline used by
 * `tiptap-markdown` (markdown-it → HTML) and parse with the same extension schema.
 * On the server, JSDOM supplies a DOM for `@tiptap/pm` `DOMParser`.
 */
import { getSchema } from '@tiptap/core';
import type { Extensions } from '@tiptap/core';
import { DOMParser as PMDOMParser } from '@tiptap/pm/model';
import { JSDOM } from 'jsdom';
import { normalizeParsedMarkdownDom } from './markdown-normalizers';
import { makeMarkdownSerializer } from './markdown-serializer';
import type { ProseMirrorNode, TiptapToMarkdownOptions } from './markdown-types';

// Re-exported because callers have always imported this from `markdown.ts`.
export type { TiptapToMarkdownOptions };
import markdownit from 'markdown-it';
import { fuzzyLinks } from '#lib/utils/markdown-linkify.ts';
import { orimoraMathPlugin } from './markdown-math-plugin';
// @ts-expect-error – markdown-it-task-lists ships no TypeScript declarations
import taskLists from 'markdown-it-task-lists';
// @ts-expect-error – markdown-it-footnote ships no TypeScript declarations
import footnotePlugin from 'markdown-it-footnote';
// @ts-expect-error – markdown-it-mark ships no TypeScript declarations
import markPlugin from 'markdown-it-mark';
// @ts-expect-error – markdown-it-sub ships no TypeScript declarations
import subPlugin from 'markdown-it-sub';
// @ts-expect-error – markdown-it-sup ships no TypeScript declarations
import supPlugin from 'markdown-it-sup';
import attrsPlugin from 'markdown-it-attrs';
// @ts-expect-error – markdown-it-emoji ships no TypeScript declarations
import { full as emojiPlugin } from 'markdown-it-emoji';
import { Markdown } from 'tiptap-markdown';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { FootnoteExtension } from '#lib/components/editor/footnote-extension.ts';
import { HeadingId } from '#lib/components/editor/heading-id.ts';
import { MermaidBlock } from '#lib/components/editor/mermaid-block.ts';
import { Callout } from '#lib/components/editor/callout.ts';
import { BlockEmbed } from '#lib/components/editor/block-embed.ts';
import { LinkCard } from '#lib/components/editor/link-card.ts';
import { Mathematics } from '@tiptap/extension-mathematics';
import { Mention } from '@tiptap/extension-mention';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { common, createLowlight } from 'lowlight';

const serverLowlight = createLowlight(common);

/**
 * Server-side TipTap extension set. Mirrors the editor schema for all Markdown-
 * representable nodes/marks so that Markdown → TipTap JSON → Markdown round-trips
 * do not silently drop content. Footnote IS Markdown-representable (`[^1]` refs +
 * `[^1]: text` definitions via markdown-it-footnote) so it is included here and
 * normalized into the editor's node shape (see `normalizeFootnotesInDom`).
 * Mermaid IS Markdown-representable too (```mermaid fenced blocks), so MermaidBlock
 * is included and ```mermaid fences are reshaped into its node (see
 * `normalizeMermaidBlocksInDom`) — otherwise MCP/Markdown imports would land as a
 * dead `language-mermaid` code block instead of a live diagram. The remaining
 * editor-only nodes (Callout, Mention, BlockEmbed, Math, Comment) stay omitted —
 * they have no canonical Markdown form.
 */
export const serverExtensions = [
	StarterKit.configure({ codeBlock: false, link: false, underline: false }),
	Underline,
	TaskList,
	TaskItem.configure({ nested: true }),
	Link,
	Table,
	TableRow,
	TableCell,
	TableHeader,
	Image.configure({ allowBase64: false }),
	CodeBlockLowlight.configure({ lowlight: serverLowlight }),
	// DR-/backlog Footnote-Roundtrip: same node spec as the editor so the schema
	// matches exactly (parseHTML `span[data-type="footnote"]`, `data-content`).
	FootnoteExtension,
	// Same node spec as the editor (parseHTML `div[data-mermaid-block]`,
	// `data-mermaid-source`) so ```mermaid fences round-trip to a live diagram.
	// The browser-only node view (mermaid + DOMPurify) is never instantiated here —
	// `getSchema` reads only the spec, so the server import stays safe.
	MermaidBlock,
	// MD-1/2/5/6: the round-trip schema must KNOW these nodes, otherwise the
	// normalised DOM is parsed and then dropped again. Like MermaidBlock above,
	// only the node spec is read here — no browser-only node view is created.
	Callout,
	Mathematics,
	Mention,
	BlockEmbed,
	LinkCard,
	// Editor-Node-Parität Tier 1 (marks) — `<mark>`/`<sub>`/`<sup>` map 1:1 to these
	// extensions' parseHTML, so no DOM normalization is needed (unlike footnotes).
	Highlight,
	Subscript,
	Superscript,
	// Tier 2 — optional `id` attribute on headings (`## H {#id}`).
	HeadingId,
	Markdown.configure({ html: false, tightLists: true, linkify: true }),
];

const serverMarkdownIt = markdownit({ html: false, linkify: true, breaks: false })
	.use(fuzzyLinks)
	.use(taskLists, {
		enabled: true,
		label: true,
	})
	// Footnote-Roundtrip: parse `[^1]` refs + `[^1]: text` definitions. Output is
	// reshaped from markdown-it-footnote's `<sup>`/`<section>` HTML into the
	// editor's inline footnote node by `normalizeFootnotesInDom`.
	.use(footnotePlugin)
	// Tier 1 inline marks: `==x==`→<mark>, `~x~`→<sub>, `^x^`→<sup>, `:joy:`→😂.
	.use(markPlugin)
	.use(subPlugin)
	.use(supPlugin)
	.use(emojiPlugin)
	// Tier 2: `{#id}` → heading `id` attribute. Locked to `id` only — no class/style/
	// arbitrary attributes — and only the heading node keeps it (see HeadingId).
	.use(attrsPlugin, { allowedAttributes: ['id'] })
	// MD-2/MD-3: `$$…$$` and `$…$`. A tokenizer rule (not a DOM pass) so LaTeX
	// backslash escapes survive — see markdown-math-plugin.ts.
	.use(orimoraMathPlugin);

/**
 * Renders Markdown to an HTML fragment (no outer `<html>`), aligned with `Markdown.configure` above.
 */
export function markdownToHtmlFragment(markdown: string): string {
	return serverMarkdownIt.render(markdown);
}

function parseHtmlFragmentToDocJson(html: string, extensions: Extensions): object {
	const schema = getSchema(extensions);
	if (typeof window !== 'undefined' && window.DOMParser) {
		const body = new window.DOMParser().parseFromString(
			`<body>${html}</body>`,
			'text/html'
		).body;
		normalizeParsedMarkdownDom(body);
		return PMDOMParser.fromSchema(schema).parse(body).toJSON();
	}
	const { window: w } = new JSDOM(`<body>${html}</body>`);
	normalizeParsedMarkdownDom(w.document.body);
	return PMDOMParser.fromSchema(schema).parse(w.document.body).toJSON();
}

/**
 * Converts a Markdown string to a TipTap-compatible ProseMirror JSON object.
 * Safe to call on the server (uses JSDOM) and in the browser.
 */
export function markdownToTiptapJson(markdown: string): object {
	const html = markdownToHtmlFragment(markdown);
	return parseHtmlFragmentToDocJson(html, serverExtensions);
}

/**
 * Converts a TipTap ProseMirror JSON object to Markdown.
 *
 * Pass `opts.baseUrl` (e.g. `event.url.origin` in a SvelteKit handler) to
 * rewrite relative image attachment paths to absolute URLs so that exported
 * Markdown files contain working `![alt](https://…)` references.
 *
 * For now this is a thin wrapper. Full round-trip for Obsidian sync
 * will be implemented in Phase 3.
 */
export function tiptapJsonToMarkdown(json: object, opts: TiptapToMarkdownOptions = {}): string {
	try {
		// Full export via editor.storage.markdown.getMarkdown() when an editor exists.
		void Markdown.configure({ html: false, tightLists: true, linkify: true });
		const serialize = makeMarkdownSerializer(opts);
		return serialize(json as ProseMirrorNode, 0);
	} catch {
		return '';
	}
}

/**
 * Extracts plain text from TipTap/ProseMirror JSON for search indexing and server-side updates.
 */
export function tiptapJsonToPlainText(json: object): string {
	const root = json as ProseMirrorNode;
	if (!root?.type) return '';

	function walk(node: ProseMirrorNode): string {
		if (node.text != null && node.text !== '') return node.text;
		const children = node.content ?? [];
		const inner = children.map(walk).join('');
		switch (node.type) {
			case 'doc':
				return inner.trim();
			case 'paragraph':
			case 'heading':
			case 'listItem':
			case 'taskItem':
			case 'blockquote':
			case 'codeBlock':
			case 'tableCell':
			case 'tableHeader':
				return inner + '\n';
			case 'bulletList':
			case 'orderedList':
			case 'taskList':
			case 'table':
			case 'tableRow':
				return inner;
			case 'hardBreak':
				return '\n';
			case 'image': {
				const alt = (node.attrs?.alt as string) ?? '';
				return alt ? alt + '\n' : '';
			}
			case 'blockEmbed': {
				const t = (node.attrs?.title as string) ?? 'Embed';
				return `[${t}]\n`;
			}
			case 'mermaidBlock':
				return '[Mermaid diagram]\n';
			case 'footnote':
				// Inline footnote body contributes to the indexed text.
				return (node.attrs?.content as string) ?? '';
			default:
				return inner;
		}
	}

	return walk(root)
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}
