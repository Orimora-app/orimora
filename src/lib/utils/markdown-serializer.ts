/**
 * The TipTap JSON → Markdown direction. Split out of `markdown.ts` so the parse
 * and serialise halves each stay inside the monolith budget; the pair is pinned
 * by `markdown-roundtrip.test.ts`.
 */

import type { ProseMirrorNode, TiptapToMarkdownOptions } from './markdown-types';
import { MENTION_SCHEME, EMBED_MARKER, CARD_MARKER } from './markdown-normalizers';

/**
 * Escapes text that goes into the `[…]` slot of a link or image. A mention
 * label is a display name and an embed title is user-set: unescaped, a `](url)`
 * inside either turns the exported Markdown into an attacker-chosen link that
 * still renders as the original label in Obsidian or on GitHub.
 */
function escapeLinkText(text: string): string {
	return text.replace(/([\\[\]])/g, '\\$1');
}

/**
 * Picks a fence long enough to contain the code. Without this, a snippet that
 * itself contains ``` splits the document into three blocks and loses text.
 */
function fenceFor(code: string): string {
	let longest = 0;
	for (const run of code.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
	return '`'.repeat(Math.max(3, longest + 1));
}

/** Escapes a URL for the `(…)` slot so spaces/parens cannot break out of it. */
function escapeLinkDestination(url: string): string {
	return /[\s()<>]/.test(url) ? `<${url.replace(/([<>\\])/g, '\\$1')}>` : url;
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
export function makeMarkdownSerializer(
	opts: TiptapToMarkdownOptions
): (node: ProseMirrorNode, depth: number) => string {
	// Footnote-Roundtrip: refs are numbered in document order as they are visited,
	// and their bodies are collected here so the `doc` case can append the matching
	// `[^N]: body` definitions at the very end — mirroring the editor's export.
	let footnoteCounter = 0;
	const footnoteDefs: string[] = [];
	// MD-7: a hard break inside a heading must not emit a real line break (that
	// would terminate the heading); tracked here because the walk is depth-first
	// and synchronous.
	let inHeading = false;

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
				inHeading = true;
				const text = children.map((c) => serializeNode(c, depth)).join('');
				inHeading = false;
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
				return `${fenceFor(code)}${lang}\n${code}\n${fenceFor(code)}`;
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
				const safeAlt = escapeLinkText(alt);
				const dest = escapeLinkDestination(src);
				return title
					? `![${safeAlt}](${dest} "${title.replace(/"/g, '\\"')}")`
					: `![${safeAlt}](${dest})`;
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
				// MD-9: carry the column alignment into the GFM separator row
				// (`:---`, `:---:`, `---:`) — markdown-it turns it back into the
				// cells' `align` attribute on the way in, so this round-trips.
				const separator = (firstRow.content ?? []).map((cell) => {
					const align = cell.attrs?.align as string | undefined;
					if (align === 'center') return ':---:';
					if (align === 'right') return '---:';
					if (align === 'left') return ':---';
					return '---';
				});
				while (separator.length < headerCells.length) separator.push('---');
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
				// MD-6: the marker title makes this round-trip back into an embed
				// instead of degrading to a plain link.
				const src = (node.attrs?.src as string) ?? '';
				const title = (node.attrs?.title as string) ?? 'Embed';
				return src
					? `[${escapeLinkText(title)}](${escapeLinkDestination(src)} "${EMBED_MARKER}")`
					: `[${escapeLinkText(title)}]`;
			}

			case 'linkCard': {
				// Same marker trick as blockEmbed: a card stays a card on the way
				// back instead of degrading to a bare link. `description` and
				// `siteName` are a refetchable cache, not content, and are not
				// carried through Markdown.
				const url = (node.attrs?.url as string) ?? '';
				const cardTitle = (node.attrs?.title as string) ?? url;
				if (!url) return '';
				return `[${escapeLinkText(cardTitle)}](${escapeLinkDestination(url)} "${CARD_MARKER}")`;
			}

			case 'callout': {
				// MD-1: Obsidian/GitHub callout syntax — a blockquote whose first line
				// carries the type. Renders natively in Obsidian.
				const type = (node.attrs?.type as string) ?? 'info';
				const body = children
					.map((c) => serializeNode(c, depth))
					.join('\n\n')
					.split('\n')
					.map((l) => (l.length > 0 ? `> ${l}` : '>'))
					.join('\n');
				return `> [!${type}]\n${body}`;
			}

			case 'blockMath': {
				// MD-2: display math. Obsidian and most renderers show this.
				const latex = ((node.attrs?.latex as string) ?? '').trim();
				return latex ? `$$\n${latex}\n$$` : '';
			}

			case 'inlineMath': {
				// MD-3: inline math. The parser only accepts it back under strict
				// rules (see isLikelyInlineMath) so prices stay prose.
				const latex = ((node.attrs?.latex as string) ?? '').trim();
				return latex ? `$${latex}$` : '';
			}

			case 'mention': {
				// MD-5: keep the id — a bare "@label" would lose the reference.
				const label = (node.attrs?.label as string) ?? '';
				const id = (node.attrs?.id as string) ?? '';
				if (!label) return '';
				return id
					? `[@${escapeLinkText(label)}](${MENTION_SCHEME}${encodeURIComponent(id)})`
					: `@${escapeLinkText(label)}`;
			}

			case 'mermaidBlock': {
				const src = ((node.attrs?.source as string) ?? '').trim();
				const fence = fenceFor(src);
				return `${fence}mermaid\n${src}\n${fence}`;
			}

			case 'hardBreak':
				// MD-7: inside a heading a real line break would END the heading and
				// split it into two blocks — degrade to a space there.
				return inHeading ? ' ' : '  \n';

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
							const linkTitle = mark.attrs?.title as string | undefined;
							const dest = escapeLinkDestination(href);
							t = linkTitle
								? `[${t}](${dest} "${linkTitle.replace(/"/g, '\\"')}")`
								: `[${t}](${dest})`;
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
