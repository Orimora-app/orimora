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
import markdownit from 'markdown-it';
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
import { FootnoteExtension } from '$lib/components/editor/footnote-extension';
import { HeadingId } from '$lib/components/editor/heading-id';
import { MermaidBlock } from '$lib/components/editor/mermaid-block';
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
	.use(attrsPlugin, { allowedAttributes: ['id'] });

/**
 * Renders Markdown to an HTML fragment (no outer `<html>`), aligned with `Markdown.configure` above.
 */
export function markdownToHtmlFragment(markdown: string): string {
	return serverMarkdownIt.render(markdown);
}

/**
 * Normalizes `markdown-it-task-lists` output to the DOM shape expected by
 * `@tiptap/extension-task-list` / `@tiptap/extension-task-item`.
 *
 * markdown-it-task-lists renders:
 *   <ul><li class="task-list-item"><input type="checkbox" checked?> text</li></ul>
 *
 * Tiptap TaskList/TaskItem expect:
 *   <ul data-type="taskList">
 *     <li data-type="taskItem" data-checked="true|false"><p>text</p></li>
 *   </ul>
 */
function normalizeTaskListsInDom(root: Element): void {
	const taskItems = Array.from(root.querySelectorAll('li.task-list-item'));
	const parents = new Set<Element>();
	for (const li of taskItems) {
		const input = li.querySelector('input[type="checkbox"]');
		const checked = input?.hasAttribute('checked') ?? false;
		li.setAttribute('data-type', 'taskItem');
		li.setAttribute('data-checked', String(checked));
		li.classList.remove('task-list-item');
		// Remove any label/checkbox markers — the content should be plain text/paragraph.
		li.querySelectorAll('input[type="checkbox"]').forEach((el) => el.remove());
		li.querySelectorAll('label').forEach((el) => {
			// Unwrap: replace <label> with its children.
			while (el.firstChild) el.parentNode?.insertBefore(el.firstChild, el);
			el.remove();
		});
		if (li.parentElement) parents.add(li.parentElement);
	}
	for (const parent of parents) {
		if (parent.tagName.toLowerCase() === 'ul') {
			parent.setAttribute('data-type', 'taskList');
		}
	}
}

/**
 * Reshapes markdown-it-footnote's HTML into the editor's inline footnote node.
 *
 * markdown-it-footnote renders:
 *   …<sup class="footnote-ref"><a href="#fn1" id="fnref1">[1]</a></sup>…
 *   <hr class="footnotes-sep">
 *   <section class="footnotes"><ol class="footnotes-list">
 *     <li id="fn1" class="footnote-item"><p>Body. <a class="footnote-backref">↩︎</a></p></li>
 *   </ol></section>
 *
 * The editor stores a footnote as an inline atom carrying its (plain-text) body:
 *   <span data-type="footnote" data-content="Body."></span>
 *
 * So we (1) collect each definition's plain text keyed by its `fnN` id, (2) swap
 * every `<sup class="footnote-ref">` for the editor span with the matching body,
 * and (3) drop the trailing definition `<section>` + separator. Inline formatting
 * inside a footnote body is flattened to text — the editor footnote is plain-text
 * in v1, matching its own serializer.
 */
function normalizeFootnotesInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;

	// 1. Definition bodies, keyed by the numeric part of the `fnN` id.
	const bodies = new Map<string, string>();
	const section = root.querySelector('section.footnotes');
	if (section) {
		for (const li of Array.from(section.querySelectorAll('li.footnote-item'))) {
			const key = (li.getAttribute('id') ?? '').replace(/^fn/, '');
			if (!key) continue;
			// Drop the back-reference anchors before reading the text.
			li.querySelectorAll('a.footnote-backref').forEach((a) => a.remove());
			bodies.set(key, (li.textContent ?? '').replace(/\s+/g, ' ').trim());
		}
	}

	// 2. Replace each reference with the editor's footnote span.
	for (const sup of Array.from(root.querySelectorAll('sup.footnote-ref'))) {
		const href = sup.querySelector('a[href^="#fn"]')?.getAttribute('href') ?? '';
		const key = href.replace(/^#fn/, '').replace(/:\d+$/, '');
		const span = ownerDoc.createElement('span');
		span.setAttribute('data-type', 'footnote');
		span.setAttribute('data-content', bodies.get(key) ?? '');
		sup.replaceWith(span);
	}

	// 3. Remove the rendered definition list + separator — the bodies now live on
	// the inline nodes, and the editor appends its own definitions on export.
	section?.remove();
	root.querySelectorAll('hr.footnotes-sep').forEach((hr) => hr.remove());
}

/**
 * Reshapes a ```mermaid fenced code block into the editor's MermaidBlock node.
 *
 * markdown-it renders a fenced ```mermaid as:
 *   <pre><code class="language-mermaid">SOURCE\n</code></pre>
 *
 * The editor stores a diagram as an atom div carrying its source:
 *   <div data-mermaid-block data-mermaid-source="SOURCE"></div>
 *
 * This is the server-side counterpart to AiPanel's `rewriteMermaidFences`, so a
 * ```mermaid block written via MCP (or any Markdown import) becomes a live diagram
 * node instead of a plain `language-mermaid` code block. Must run before
 * `PMDOMParser.parse` so CodeBlockLowlight never claims the `<pre>`.
 */
function normalizeMermaidBlocksInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	const codes = Array.from(root.querySelectorAll('pre > code')).filter((c) =>
		c.classList.contains('language-mermaid')
	);
	for (const code of codes) {
		const pre = code.parentElement;
		if (!pre) continue;
		const source = (code.textContent ?? '').replace(/\n$/, '');
		const div = ownerDoc.createElement('div');
		div.setAttribute('data-mermaid-block', '');
		div.setAttribute('data-mermaid-source', source);
		pre.replaceWith(div);
	}
}

function parseHtmlFragmentToDocJson(html: string, extensions: Extensions): object {
	const schema = getSchema(extensions);
	if (typeof window !== 'undefined' && window.DOMParser) {
		const body = new window.DOMParser().parseFromString(
			`<body>${html}</body>`,
			'text/html'
		).body;
		normalizeTaskListsInDom(body);
		normalizeFootnotesInDom(body);
		normalizeMermaidBlocksInDom(body);
		return PMDOMParser.fromSchema(schema).parse(body).toJSON();
	}
	const { window: w } = new JSDOM(`<body>${html}</body>`);
	normalizeTaskListsInDom(w.document.body);
	normalizeFootnotesInDom(w.document.body);
	normalizeMermaidBlocksInDom(w.document.body);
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

export interface TiptapToMarkdownOptions {
	/**
	 * Server origin (e.g. "https://app.orimora.com") used to rewrite relative
	 * attachment URLs (`/uploads/…`) to absolute URLs in the exported Markdown.
	 * Without this, images uploaded to the server produce broken links in any
	 * context outside the running Orimora instance.
	 *
	 * Leave undefined when serializing for in-memory use (search indexing, etc.)
	 * where absolute URLs are not required.
	 */
	baseUrl?: string;

	/**
	 * Optional callback to rewrite image `src` values before serialization.
	 * Takes priority over `baseUrl` when both are provided.
	 *
	 * Primary use-case: ZIP export, where each image is bundled as a file and
	 * the Markdown should reference it as `./images/{basename}` rather than an
	 * absolute URL.
	 *
	 * @example
	 * resolveSrc: (src) => src.startsWith('/uploads/')
	 *   ? `./images/${src.split('/').pop()}`
	 *   : src
	 */
	resolveSrc?: (src: string) => string;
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

interface ProseMirrorNode {
	type: string;
	content?: ProseMirrorNode[];
	text?: string;
	marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
	attrs?: Record<string, unknown>;
}

/**
 * Returns a recursive Markdown serializer that closes over `opts`.
 *
 * Using a factory rather than passing `opts` through every recursive call keeps
 * all internal call-sites unchanged and avoids leaking the option into the
 * public-facing `ProseMirrorNode` interface.
 *
 * Round-trip scope: headings, paragraphs, emphasis (bold/italic/strike/code/underline/link),
 * lists (bullet/ordered/task, nested), blockquote, fenced code block (with language),
 * horizontal rule, GFM tables, images (relative and external URLs). Editor-only nodes
 * (BlockEmbed, Mermaid, Math, Footnote, Callout, Mention, Comment) get a best-effort
 * representation or are skipped — see `internal/backlog.md` for planned roundtrips.
 */
function makeMarkdownSerializer(
	opts: TiptapToMarkdownOptions
): (node: ProseMirrorNode, depth: number) => string {
	// Footnote-Roundtrip: refs are numbered in document order as they are visited,
	// and their bodies are collected here so the `doc` case can append the matching
	// `[^N]: body` definitions at the very end — mirroring the editor's export.
	let footnoteCounter = 0;
	const footnoteDefs: string[] = [];

	function serialize(node: ProseMirrorNode, depth: number): string {
		return serializeNode(node, depth);
	}

	function serializeNode(node: ProseMirrorNode, depth: number): string {
		const children = node.content ?? [];

		switch (node.type) {
			case 'doc': {
				// `map` runs eagerly, so footnote refs increment the counter and fill
				// `footnoteDefs` before we read them here.
				const body = children
					.map((c) => serializeNode(c, depth))
					.filter((s) => s.length > 0)
					.join('\n\n');
				if (footnoteDefs.length === 0) return body;
				return body + '\n\n' + footnoteDefs.join('\n');
			}

			case 'paragraph':
				return children.map((c) => serializeNode(c, depth)).join('');

			case 'heading': {
				const level = (node.attrs?.level as number) ?? 1;
				const text = children.map((c) => serializeNode(c, depth)).join('');
				// Tier 2: re-emit the `{#id}` anchor when the heading carries one.
				const id = node.attrs?.id as string | undefined;
				return '#'.repeat(level) + ' ' + text + (id ? ` {#${id}}` : '');
			}

			case 'bulletList':
				return children.map((c) => serializeNode(c, depth)).join('\n');

			case 'orderedList': {
				let idx = (node.attrs?.start as number) ?? 1;
				return children
					.map((c) => {
						const rendered = serializeNode(c, depth);
						// Strip the default "- " prefix from listItem and replace with ordered marker.
						const marker = `${idx++}. `;
						return marker + rendered.replace(/^- /, '');
					})
					.join('\n');
			}

			case 'listItem': {
				// A listItem contains block children (paragraph, nested list, …).
				// First block is inline → stays on the same line as the marker.
				// Subsequent blocks (nested lists) are indented by two spaces.
				const blocks = children.map((c) => serializeNode(c, depth + 1));
				if (blocks.length === 0) return '- ';
				const [first, ...rest] = blocks;
				const head = '- ' + first;
				if (rest.length === 0) return head;
				const indented = rest
					.filter((b) => b.length > 0)
					.map((b) =>
						b
							.split('\n')
							.map((l) => '  ' + l)
							.join('\n')
					)
					.join('\n');
				return head + '\n' + indented;
			}

			case 'taskList':
				return children.map((c) => serializeNode(c, depth)).join('\n');

			case 'taskItem': {
				const checked = Boolean(node.attrs?.checked);
				const marker = checked ? '- [x] ' : '- [ ] ';
				const blocks = children.map((c) => serializeNode(c, depth + 1));
				if (blocks.length === 0) return marker;
				const [first, ...rest] = blocks;
				const head = marker + first;
				if (rest.length === 0) return head;
				const indented = rest
					.filter((b) => b.length > 0)
					.map((b) =>
						b
							.split('\n')
							.map((l) => '  ' + l)
							.join('\n')
					)
					.join('\n');
				return head + '\n' + indented;
			}

			case 'codeBlock': {
				const lang = (node.attrs?.language as string) ?? '';
				const code = children.map((c) => serializeNode(c, depth)).join('');
				return `\`\`\`${lang}\n${code}\n\`\`\``;
			}

			case 'blockquote':
				return children
					.map((c) => serializeNode(c, depth))
					.join('\n\n')
					.split('\n')
					.map((l) => '> ' + l)
					.join('\n');

			case 'horizontalRule':
				return '---';

			case 'image': {
				const rawSrc = (node.attrs?.src as string) ?? '';
				const alt = (node.attrs?.alt as string) ?? '';
				const title = node.attrs?.title as string | undefined;
				if (!rawSrc) return '';
				// resolveSrc takes priority; fall back to baseUrl prefix for relative paths.
				const src = opts.resolveSrc
					? opts.resolveSrc(rawSrc)
					: opts.baseUrl && rawSrc.startsWith('/')
						? `${opts.baseUrl}${rawSrc}`
						: rawSrc;
				return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`;
			}

			case 'table': {
				// GFM table. We treat the first row as header; if the first row has no
				// tableHeader cells we still emit a placeholder separator so the output
				// parses as a valid GFM table.
				const rows = children.filter((c) => c.type === 'tableRow');
				const firstRow = rows[0];
				if (!firstRow) return '';
				const renderRow = (row: ProseMirrorNode): string[] => {
					return (row.content ?? []).map((cell) =>
						(cell.content ?? [])
							.map((c) => serializeNode(c, depth))
							.join(' ')
							// Collapse internal newlines — GFM tables are single-line per cell.
							.replace(/\n+/g, ' ')
							.replace(/\|/g, '\\|')
							.trim()
					);
				};
				const headerCells = renderRow(firstRow);
				const separator = headerCells.map(() => '---');
				const bodyRows = rows.slice(1).map(renderRow);
				const lines: string[] = [];
				lines.push('| ' + headerCells.join(' | ') + ' |');
				lines.push('| ' + separator.join(' | ') + ' |');
				for (const r of bodyRows) {
					// Pad to header width
					while (r.length < headerCells.length) r.push('');
					lines.push('| ' + r.join(' | ') + ' |');
				}
				return lines.join('\n');
			}

			case 'blockEmbed': {
				const src = (node.attrs?.src as string) ?? '';
				const title = (node.attrs?.title as string) ?? 'Embed';
				return src ? `[${title}](${src})` : `[${title}]`;
			}

			case 'mermaidBlock': {
				const src = (node.attrs?.source as string) ?? '';
				return '```mermaid\n' + src.trim() + '\n```';
			}

			case 'hardBreak':
				return '  \n';

			case 'footnote': {
				footnoteCounter += 1;
				const content = (node.attrs?.content as string) ?? '';
				footnoteDefs.push(`[^${footnoteCounter}]: ${content}`);
				return `[^${footnoteCounter}]`;
			}

			case 'text': {
				let t = node.text ?? '';
				const marks = node.marks ?? [];
				for (const mark of marks) {
					switch (mark.type) {
						case 'bold':
							t = `**${t}**`;
							break;
						case 'italic':
							t = `_${t}_`;
							break;
						case 'strike':
							t = `~~${t}~~`;
							break;
						case 'code':
							t = `\`${t}\``;
							break;
						case 'underline':
							t = `<u>${t}</u>`;
							break;
						case 'highlight':
							t = `==${t}==`;
							break;
						case 'subscript':
							t = `~${t}~`;
							break;
						case 'superscript':
							t = `^${t}^`;
							break;
						case 'link': {
							const href = (mark.attrs?.href as string) ?? '#';
							t = `[${t}](${href})`;
							break;
						}
					}
				}
				return t;
			}

			default:
				return children.map((c) => serializeNode(c, depth)).join('');
		}
	}

	return serialize;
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
