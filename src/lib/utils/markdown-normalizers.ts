/**
 * DOM normalisers for freshly parsed Markdown HTML (MD-1 … MD-9).
 *
 * markdown-it produces generic HTML; the editor schema expects specific shapes
 * (`div[data-callout-type]`, `span[data-type="inline-math"]`, …). Each function
 * here rewrites one of those, so a document survives
 * `tiptapJsonToMarkdown → markdownToTiptapJson` unchanged. Extracted from
 * markdown.ts to keep both files inside the monolith budget.
 *
 * The matching serialisation lives in `makeMarkdownSerializer`; the pair is
 * pinned by `markdown-roundtrip.test.ts`.
 */

import { CALLOUT_TYPE_NAMES } from '#lib/components/editor/callout.ts';
import { resolveEmbedUrl } from './embed-url';

/** Link target prefix that identifies a serialised mention (MD-5). */
export const MENTION_SCHEME = 'orimora:mention/';
/** Link title that identifies a serialised block embed (MD-6). */
export const EMBED_MARKER = 'orimora:embed';
/** Link title that identifies a serialised link card. */
export const CARD_MARKER = 'orimora:card';

/** The serializer percent-encodes the mention id; markdown-it may re-encode it. */
function decodeMentionId(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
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
 * MD-1: turns an Obsidian/GitHub callout (`> [!info]` as the first line of a
 * blockquote) back into the editor's callout node. markdown-it renders it as a
 * plain `<blockquote>` whose first paragraph starts with the marker.
 */
const CALLOUT_TYPES: ReadonlySet<string> = new Set(CALLOUT_TYPE_NAMES);

function normalizeCalloutsInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	for (const quote of Array.from(root.querySelectorAll('blockquote'))) {
		const first = quote.firstElementChild;
		if (!first || first.tagName.toLowerCase() !== 'p') continue;

		// The marker sits in the FIRST TEXT NODE. Never touch `textContent` of the
		// paragraph: markdown-it merges the marker line and the following line into
		// one paragraph (lazy continuation), so rewriting textContent would flatten
		// every mark and inline node in the callout's first line (bold, links,
		// code, images, mentions). Only the marker text itself may be cut.
		const marker = ownerDoc
			.createTreeWalker(first, 4 /* SHOW_TEXT */)
			.nextNode() as Text | null;
		if (!marker) continue;
		const match = /^\s*\[!([a-zA-Z]+)\][+-]?[ \t]*([^\n]*)\n?/.exec(marker.nodeValue ?? '');
		if (!match) continue;
		const type = (match[1] ?? '').toLowerCase();
		if (!CALLOUT_TYPES.has(type)) continue;

		const title = (match[2] ?? '').trim();
		marker.nodeValue = (marker.nodeValue ?? '').slice(match[0].length);

		const div = ownerDoc.createElement('div');
		div.setAttribute('data-callout-type', type);

		// Obsidian allows a title on the marker line. We have no title attribute,
		// so keep it as its own leading paragraph instead of merging it into the
		// body (which would silently glue "Titel" and the first body word).
		if (title.length > 0) {
			const titlePara = ownerDoc.createElement('p');
			const strong = ownerDoc.createElement('strong');
			strong.textContent = title;
			titlePara.appendChild(strong);
			div.appendChild(titlePara);
		}
		// Drop the marker paragraph only when nothing survived in it.
		if ((first.textContent ?? '').trim().length === 0 && first.children.length === 0) {
			first.remove();
		}
		while (quote.firstChild) div.appendChild(quote.firstChild);
		quote.replaceWith(div);
	}
}

/**
 * MD-4: rebuilds underline (`<u>…</u>`), which the `html: false` parser escapes
 * to plain text. Inline math is NOT handled here — it comes from the tokenizer
 * (markdown-math-plugin.ts), because a DOM pass runs after markdown-it has
 * already resolved the LaTeX backslash escapes.
 */
const UNDERLINE_TEXT = /<u>([\s\S]*?)<\/u>/g;

function normalizeUnderlineInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	// Text nodes only — never touch attributes or existing elements.
	const walker = ownerDoc.createTreeWalker(root, 4 /* SHOW_TEXT */);
	const targets: Text[] = [];
	let current = walker.nextNode();
	while (current) {
		targets.push(current as Text);
		current = walker.nextNode();
	}

	for (const textNode of targets) {
		const value = textNode.nodeValue ?? '';
		if (!value.includes('<u>')) continue;
		// Never reinterpret code content.
		if (textNode.parentElement?.closest('code, pre')) continue;

		const frag = ownerDoc.createDocumentFragment();
		let last = 0;
		const pattern = new RegExp(UNDERLINE_TEXT.source, 'g');
		let m: RegExpExecArray | null;
		while ((m = pattern.exec(value)) !== null) {
			const [whole, underlined] = m;
			// An empty `<u></u>` would otherwise be replaced by an element the
			// schema drops, silently deleting the surrounding text run.
			if ((underlined ?? '').length === 0) continue;

			if (m.index > last)
				frag.appendChild(ownerDoc.createTextNode(value.slice(last, m.index)));
			const u = ownerDoc.createElement('u');
			u.textContent = underlined ?? '';
			frag.appendChild(u);
			last = m.index + whole.length;
		}
		if (last === 0) continue;
		if (last < value.length) frag.appendChild(ownerDoc.createTextNode(value.slice(last)));
		textNode.replaceWith(frag);
	}
}

function normalizeMarkerLinksInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	for (const link of Array.from(root.querySelectorAll('a[href]'))) {
		const href = link.getAttribute('href') ?? '';
		const title = link.getAttribute('title') ?? '';

		if (href.startsWith(MENTION_SCHEME)) {
			const span = ownerDoc.createElement('span');
			span.setAttribute('data-type', 'mention');
			span.setAttribute('data-id', decodeMentionId(href.slice(MENTION_SCHEME.length)));
			span.setAttribute('data-label', (link.textContent ?? '').replace(/^@/, ''));
			link.replaceWith(span);
			continue;
		}
		if (title === CARD_MARKER) {
			// A card is not an iframe, so there is no allowlist to check — but the
			// href still has to be a real http(s) URL, not `data:` or a relative
			// path that would produce a card pointing at our own origin.
			if (!/^https?:\/\//i.test(href)) continue;
			const div = ownerDoc.createElement('div');
			div.setAttribute('data-link-card-url', href);
			const label = (link.textContent ?? '').trim();
			if (label.length > 0 && label !== href) {
				div.setAttribute('data-link-card-title', label);
			}
			replaceBlockLevel(link, div);
			continue;
		}
		if (title === EMBED_MARKER) {
			// The UI path validates through `resolveEmbedUrl` (HTTPS + provider
			// allowlist). Markdown import must not be a hole around it: an
			// unvalidated href here would become an <iframe src> straight from an
			// imported file. A rejected link simply stays a link.
			const resolved = resolveEmbedUrl(href);
			if (!resolved.ok) continue;
			const div = ownerDoc.createElement('div');
			div.setAttribute('data-embed-src', resolved.src);
			div.setAttribute('data-embed-title', link.textContent ?? '');
			replaceBlockLevel(link, div);
		}
	}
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
/**
 * Swaps a block node in for an inline link. When the link is the only content
 * of its paragraph the paragraph goes too, otherwise a stray empty <p> would
 * survive around the block.
 */
function replaceBlockLevel(link: Element, block: Element): void {
	const parent = link.parentElement;
	if (parent && parent.tagName.toLowerCase() === 'p' && parent.childNodes.length === 1) {
		parent.replaceWith(block);
	} else {
		link.replaceWith(block);
	}
}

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

/**
 * MD-8: unwraps a paragraph whose only child is an image. `image` is a BLOCK
 * node here, so `<p><img></p>` is invalid — ProseMirror hoists the image out
 * and leaves a stray empty paragraph behind.
 *
 * (An image INSIDE a list item is a different story: `listItem` requires a
 * paragraph as its first child, so the schema cannot hold one there at all —
 * the editor cannot produce it either. Nothing to repair.)
 */
function normalizeStandaloneImagesInDom(root: Element): void {
	for (const para of Array.from(root.querySelectorAll('p'))) {
		const children = Array.from(para.childNodes).filter(
			(n) => n.nodeType !== 3 || (n.nodeValue ?? '').trim().length > 0
		);
		if (children.length !== 1) continue;
		const only = children[0];
		if (!only || only.nodeType !== 1) continue;
		if ((only as Element).tagName.toLowerCase() !== 'img') continue;
		para.replaceWith(only);
	}
}

/**
 * markdown-it terminates every fenced block with a newline, so a code block
 * grew by one "\n" on EVERY round-trip — an Obsidian sync loop would keep
 * appending blank lines. Strip the single trailing newline the fence added.
 */
function normalizeCodeBlocksInDom(root: Element): void {
	for (const code of Array.from(root.querySelectorAll('pre > code'))) {
		const value = code.textContent ?? '';
		if (value.endsWith('\n')) code.textContent = value.slice(0, -1);
	}
}

/**
 * The single normalisation pipeline applied to freshly parsed Markdown HTML —
 * shared by the browser and the JSDOM path so both produce the same document
 * (they used to drift: the browser path only ran three of them).
 */
export function normalizeParsedMarkdownDom(body: Element): void {
	normalizeTaskListsInDom(body);
	normalizeFootnotesInDom(body);
	normalizeMermaidBlocksInDom(body);
	normalizeCalloutsInDom(body);
	normalizeUnderlineInDom(body);
	normalizeMarkerLinksInDom(body);
	normalizeStandaloneImagesInDom(body);
	normalizeCodeBlocksInDom(body);
}
