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

/** Link target prefix that identifies a serialised mention (MD-5). */
export const MENTION_SCHEME = 'orimora:mention/';
/** Link title that identifies a serialised block embed (MD-6). */
export const EMBED_MARKER = 'orimora:embed';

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
const CALLOUT_TYPES = new Set(['info', 'warning', 'danger', 'success', 'note']);

function normalizeCalloutsInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	for (const quote of Array.from(root.querySelectorAll('blockquote'))) {
		const first = quote.firstElementChild;
		if (!first || first.tagName.toLowerCase() !== 'p') continue;
		const match = /^\s*\[!([a-zA-Z]+)\]\s*\n?/.exec(first.textContent ?? '');
		if (!match) continue;
		const type = (match[1] ?? '').toLowerCase();
		if (!CALLOUT_TYPES.has(type)) continue;

		// Drop the marker from the first paragraph; remove it when nothing is left.
		const remainder = (first.textContent ?? '').slice(match[0].length);
		if (remainder.trim().length === 0) first.remove();
		else first.textContent = remainder;

		const div = ownerDoc.createElement('div');
		div.setAttribute('data-callout', '');
		div.setAttribute('data-callout-type', type);
		while (quote.firstChild) div.appendChild(quote.firstChild);
		quote.replaceWith(div);
	}
}

/**
 * MD-2: a paragraph consisting solely of `$$ … $$` becomes a block math node.
 * (markdown-it has no math plugin here — no new dependency for one node type.)
 */
function normalizeBlockMathInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	for (const para of Array.from(root.querySelectorAll('p'))) {
		const text = (para.textContent ?? '').trim();
		const match = /^\$\$([\s\S]+?)\$\$$/.exec(text);
		if (!match) continue;
		const latex = (match[1] ?? '').trim();
		if (!latex) continue;
		const div = ownerDoc.createElement('div');
		div.setAttribute('data-type', 'block-math');
		div.setAttribute('data-latex', latex);
		para.replaceWith(div);
	}
}

/**
 * MD-3 + MD-4: rebuilds inline math (`$…$`) and underline (`<u>…</u>`, escaped
 * to text by the `html: false` parser) from plain text nodes.
 *
 * Inline math is deliberately hard to trigger: no whitespace directly inside
 * the delimiters AND at least one LaTeX-ish character. That keeps "5$ und 10$"
 * and "Preis 5$-10$" prose — the round-trip matrix pins both.
 */
const INLINE_MATH = /\$([^\s$][^$]*?[^\s$]|[^\s$])\$/g;
const UNDERLINE_TEXT = /<u>([\s\S]*?)<\/u>/g;

function isLikelyInlineMath(latex: string): boolean {
	return /[\\^_{}]/.test(latex);
}

function normalizeInlineSyntaxInDom(root: Element): void {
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
		if (!value.includes('$') && !value.includes('<u>')) continue;
		// Never reinterpret code content.
		if (textNode.parentElement?.closest('code, pre')) continue;

		const frag = ownerDoc.createDocumentFragment();
		let last = 0;
		const pattern = new RegExp(`${UNDERLINE_TEXT.source}|${INLINE_MATH.source}`, 'g');
		let m: RegExpExecArray | null;
		while ((m = pattern.exec(value)) !== null) {
			const [whole, underlined, latex] = m;
			const isMath = underlined === undefined;
			if (isMath && !isLikelyInlineMath(latex ?? '')) continue;

			if (m.index > last)
				frag.appendChild(ownerDoc.createTextNode(value.slice(last, m.index)));
			if (isMath) {
				const span = ownerDoc.createElement('span');
				span.setAttribute('data-type', 'inline-math');
				span.setAttribute('data-latex', (latex ?? '').trim());
				frag.appendChild(span);
			} else {
				const u = ownerDoc.createElement('u');
				u.textContent = underlined ?? '';
				frag.appendChild(u);
			}
			last = m.index + whole.length;
		}
		if (last === 0) continue;
		if (last < value.length) frag.appendChild(ownerDoc.createTextNode(value.slice(last)));
		textNode.replaceWith(frag);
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
 * MD-5 + MD-6: rebuilds mentions and block embeds from their marker links
 * (`[@Label](orimora:mention/ID)` / `[Title](url "orimora:embed")`).
 */
function normalizeMarkerLinksInDom(root: Element): void {
	const ownerDoc = root.ownerDocument;
	if (!ownerDoc) return;
	for (const link of Array.from(root.querySelectorAll('a[href]'))) {
		const href = link.getAttribute('href') ?? '';
		const title = link.getAttribute('title') ?? '';

		if (href.startsWith(MENTION_SCHEME)) {
			const span = ownerDoc.createElement('span');
			span.setAttribute('data-type', 'mention');
			span.setAttribute('data-id', href.slice(MENTION_SCHEME.length));
			span.setAttribute('data-label', (link.textContent ?? '').replace(/^@/, ''));
			link.replaceWith(span);
			continue;
		}
		if (title === EMBED_MARKER) {
			const div = ownerDoc.createElement('div');
			div.setAttribute('data-embed-src', href);
			div.setAttribute('data-embed-title', link.textContent ?? '');
			// The embed is a block node — replace the whole wrapping paragraph
			// when the link is its only content.
			const parent = link.parentElement;
			if (parent && parent.tagName.toLowerCase() === 'p' && parent.childNodes.length === 1) {
				parent.replaceWith(div);
			} else {
				link.replaceWith(div);
			}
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
 * The single normalisation pipeline applied to freshly parsed Markdown HTML —
 * shared by the browser and the JSDOM path so both produce the same document
 * (they used to drift: the browser path only ran three of them).
 */
export function normalizeParsedMarkdownDom(body: Element): void {
	normalizeTaskListsInDom(body);
	normalizeFootnotesInDom(body);
	normalizeMermaidBlocksInDom(body);
	normalizeCalloutsInDom(body);
	normalizeBlockMathInDom(body);
	normalizeInlineSyntaxInDom(body);
	normalizeMarkerLinksInDom(body);
	normalizeStandaloneImagesInDom(body);
	normalizeCodeBlocksInDom(body);
}
