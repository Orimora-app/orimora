/**
 * MCP-B: anchored text patching on ProseMirror JSON.
 *
 * The MCP write tools could only ADD content (append/prepend/insert-after-
 * heading) or replace the WHOLE body. Changing a sentence therefore forced a
 * full replace — which means the client has to resend the entire body (lost
 * updates when its copy is stale) and, because that body travels as Markdown,
 * silently drops every node Markdown cannot express (see markdown-fidelity).
 *
 * This module patches by ANCHOR instead: find `oldStr` in the document's text
 * and replace it. Two properties fall out of that:
 *   - Nothing outside the match is touched — callouts, math, comment marks and
 *     mermaid diagrams elsewhere in the document survive untouched.
 *   - A missing anchor IS the conflict detection: if someone changed that
 *     passage meanwhile, the patch refuses instead of overwriting.
 *
 * Semantics (mirrored in the tool description):
 *   - `oldStr` matches the PLAIN TEXT of the document, not its Markdown
 *     rendering (`## Title` matches as `Title`).
 *   - Match inside ONE text block → surgical inline replace; surrounding marks
 *     (bold, links, …) are preserved and `newStr` inherits the marks at the
 *     match start.
 *   - Match spanning several text blocks → the covered TOP-LEVEL blocks are
 *     replaced by `newStr` (parsed as Markdown; empty string deletes them).
 *     The anchor must cover those blocks completely, otherwise it is refused.
 *   - A match may not span a non-text inline node (math, mention, hard break) —
 *     that would silently destroy it, so it is refused.
 */
import { markdownToTiptapJson } from '#lib/utils/markdown.ts';

/** ProseMirror document JSON (`{ type: 'doc', content: [...] }`). */
export type DocJson = Record<string, unknown>;

interface PmNode {
	type?: unknown;
	text?: unknown;
	marks?: unknown;
	content?: unknown;
	[key: string]: unknown;
}

export class PatchAnchorNotFoundError extends Error {
	constructor(public readonly anchor: string) {
		super('The anchor text was not found in this document');
		this.name = 'PatchAnchorNotFoundError';
	}
}

export class PatchAnchorAmbiguousError extends Error {
	constructor(
		public readonly anchor: string,
		public readonly matches: number
	) {
		super(`The anchor text appears ${matches} times — it must be unique`);
		this.name = 'PatchAnchorAmbiguousError';
	}
}

export class PatchAnchorUnsafeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PatchAnchorUnsafeError';
	}
}

/** Separator between text blocks in the search projection (blank line, like Markdown). */
const BLOCK_SEPARATOR = '\n\n';

function nodes(node: PmNode): PmNode[] {
	return Array.isArray(node.content) ? (node.content as PmNode[]) : [];
}

/**
 * A text block is a node whose children are all leaves (text, hard break,
 * math, mention …) — i.e. paragraphs, headings and code blocks, wherever they
 * sit in the tree.
 */
function isTextBlock(node: PmNode): boolean {
	return Array.isArray(node.content) && nodes(node).every((c) => !Array.isArray(c.content));
}

interface BlockRef {
	/** The text block itself (mutated in place on a patch). */
	node: PmNode;
	/** Index of the top-level ancestor in `doc.content`. */
	topIndex: number;
	/** Concatenated text of the block; non-text leaves contribute nothing. */
	text: string;
	/** Offset of this block's text inside the document projection. */
	start: number;
}

/**
 * Text of a block. Hard breaks count as the newline they render as, so an
 * anchor copied from Markdown spans them naturally (critic MITTEL-5); every
 * other non-text leaf (math, mention) stays invisible and is protected by the
 * span check in `replaceInBlock`.
 */
function leafText(node: PmNode): string {
	if (typeof node.text === 'string') return node.text;
	return node.type === 'hardBreak' ? '\n' : '';
}

function blockText(node: PmNode): string {
	return nodes(node).map(leafText).join('');
}

/** Collects every text block in document order with its top-level ancestor index. */
function collectBlocks(doc: DocJson): BlockRef[] {
	const blocks: BlockRef[] = [];
	let offset = 0;
	const visit = (node: PmNode, topIndex: number): void => {
		if (isTextBlock(node)) {
			const text = blockText(node);
			blocks.push({ node, topIndex, text, start: offset });
			offset += text.length + BLOCK_SEPARATOR.length;
			return;
		}
		for (const child of nodes(node)) visit(child, topIndex);
	};
	nodes(doc as PmNode).forEach((child, index) => visit(child, index));
	return blocks;
}

/** Start offsets of `needle`; `step` 1 counts overlapping candidates too. */
function findAll(haystack: string, needle: string, overlapping = false): number[] {
	const hits: number[] = [];
	let from = 0;
	for (;;) {
		const at = haystack.indexOf(needle, from);
		if (at === -1) return hits;
		hits.push(at);
		from = overlapping ? at + 1 : at + needle.length;
	}
}

/**
 * Rebuilds a text block's inline children with [from, to) replaced by `newStr`.
 * Marks on the untouched remainders are preserved; `newStr` inherits the marks
 * of the first overwritten text node. Refuses when a non-text inline node sits
 * strictly inside the range (it would vanish without the caller noticing).
 */
function replaceInBlock(block: PmNode, from: number, to: number, newStr: string): void {
	const out: PmNode[] = [];
	let cursor = 0;
	let inheritedMarks: unknown;
	let inserted = false;

	const insertReplacement = (): void => {
		if (inserted) return;
		inserted = true;
		if (newStr.length === 0) return;
		out.push({
			type: 'text',
			text: newStr,
			...(inheritedMarks ? { marks: inheritedMarks } : {}),
		});
	};

	for (const child of nodes(block)) {
		const isHardBreak = child.type === 'hardBreak';
		if (typeof child.text !== 'string' && !isHardBreak) {
			// Zero-width leaf (math, mention …) — invisible to the anchor, so a
			// match must never span it.
			if (cursor > from && cursor < to) {
				throw new PatchAnchorUnsafeError(
					`The anchor spans a ${String(child.type ?? 'non-text')} node. Narrow the anchor so it only covers plain text.`
				);
			}
			out.push(child);
			continue;
		}
		const value = isHardBreak ? '\n' : (child.text as string);
		const start = cursor;
		const end = cursor + value.length;
		cursor = end;

		if (end <= from || start >= to) {
			out.push(child);
			continue;
		}
		// A hard break inside the match is consumed with it (it IS one character
		// of the anchor), so no partial coverage is possible.
		if (isHardBreak) {
			insertReplacement();
			continue;
		}
		// Leading remainder before the match.
		if (start < from) {
			out.push({ ...child, text: value.slice(0, from - start) });
		}
		if (inheritedMarks === undefined && child.marks !== undefined) {
			inheritedMarks = child.marks;
		}
		insertReplacement();
		// Trailing remainder after the match.
		if (end > to) {
			out.push({ ...child, text: value.slice(to - start) });
		}
	}
	insertReplacement();
	block.content = out;
}

/** Deep clone via JSON — the transforms must never mutate the caller's input. */
function clone(doc: DocJson): DocJson {
	return JSON.parse(JSON.stringify(doc)) as DocJson;
}

/**
 * Applies one anchored replacement. Returns a NEW document; the input is not
 * mutated. Throws {@link PatchAnchorNotFoundError} /
 * {@link PatchAnchorAmbiguousError} / {@link PatchAnchorUnsafeError}.
 */
export function patchContent(
	current: DocJson,
	oldStr: string,
	newStr: string,
	opts: { replaceAll?: boolean } = {}
): DocJson {
	if (oldStr.length === 0) {
		throw new PatchAnchorUnsafeError('The anchor text must not be empty');
	}
	const next = clone(current);
	const blocks = collectBlocks(next);
	const projection = blocks.map((b) => b.text).join(BLOCK_SEPARATOR);
	// Uniqueness is judged on OVERLAPPING candidates ("aa" in "aaa" is
	// ambiguous, critic NIEDRIG-8); the actual replacement walks
	// non-overlapping matches so nothing is replaced twice.
	const candidates = findAll(projection, oldStr, true);
	if (candidates.length === 0) throw new PatchAnchorNotFoundError(oldStr);
	if (candidates.length > 1 && opts.replaceAll !== true) {
		throw new PatchAnchorAmbiguousError(oldStr, candidates.length);
	}
	const hits = findAll(projection, oldStr);
	for (const hit of hits) assertCodepointBoundaries(projection, hit, hit + oldStr.length);

	// Apply back-to-front so earlier offsets stay valid.
	for (const hit of [...hits].reverse()) {
		applyOne(next, blocks, hit, hit + oldStr.length, newStr);
	}
	// The editor schema requires at least one block — deleting everything must
	// leave an empty paragraph, not an invalid empty doc (critic MITTEL-3).
	if (nodes(next as PmNode).length === 0) {
		(next as PmNode).content = [{ type: 'paragraph' }];
	}
	return next;
}

/**
 * Refuses an anchor that starts or ends inside a surrogate pair — slicing there
 * would leave a lone surrogate in the stored text (critic NIEDRIG-9).
 */
function assertCodepointBoundaries(projection: string, from: number, to: number): void {
	const splitsPair = (at: number): boolean => {
		if (at <= 0 || at >= projection.length) return false;
		const prev = projection.charCodeAt(at - 1);
		const cur = projection.charCodeAt(at);
		return prev >= 0xd800 && prev <= 0xdbff && cur >= 0xdc00 && cur <= 0xdfff;
	};
	if (splitsPair(from) || splitsPair(to)) {
		throw new PatchAnchorUnsafeError(
			'The anchor starts or ends inside a multi-byte character (emoji). Extend it to whole characters.'
		);
	}
}

function applyOne(
	doc: DocJson,
	blocks: BlockRef[],
	from: number,
	to: number,
	newStr: string
): void {
	const startBlock = blocks.find((b) => from >= b.start && from <= b.start + b.text.length);
	const endBlock = [...blocks]
		.reverse()
		.find((b) => to >= b.start && to <= b.start + b.text.length);
	if (!startBlock || !endBlock) {
		// Only reachable if the match lies inside a block separator.
		throw new PatchAnchorUnsafeError(
			'The anchor starts or ends between blocks. Include the full text of the blocks you want to change.'
		);
	}

	if (startBlock === endBlock) {
		replaceInBlock(startBlock.node, from - startBlock.start, to - startBlock.start, newStr);
		return;
	}

	// Cross-block: the replacement splices whole TOP-LEVEL nodes, so the anchor
	// must cover every one of them completely. Two ways that could silently
	// destroy content, both refused here (critic HOCH-1 / HOCH-2):
	//   - a container (list, table, callout, quote) whose other text blocks lie
	//     outside the anchor — splicing it would drop those too;
	//   - a node WITHOUT text (formula, diagram, image, divider) inside the span:
	//     it contributes nothing to the projection, so the anchor cannot mention
	//     it — and get_document does not even render block math.
	const topFrom = startBlock.topIndex;
	const topTo = endBlock.topIndex;
	const withText = new Set<number>();
	for (const block of blocks) {
		if (block.topIndex < topFrom || block.topIndex > topTo) continue;
		withText.add(block.topIndex);
		if (block.start < from || block.start + block.text.length > to) {
			throw new PatchAnchorUnsafeError(
				'The anchor only partially covers a block. When it spans block boundaries it must contain the FULL text of every affected block (including all list items, table cells or quote lines).'
			);
		}
	}
	for (let i = topFrom; i <= topTo; i += 1) {
		if (!withText.has(i)) {
			throw new PatchAnchorUnsafeError(
				'The anchored range contains a block with no text (formula, diagram, image or divider) that the anchor cannot address. Patch the surrounding paragraphs one at a time.'
			);
		}
	}
	const replacement =
		newStr.trim().length > 0 ? nodes(markdownToTiptapJson(newStr) as PmNode) : [];
	const content = nodes(doc as PmNode);
	content.splice(topFrom, topTo - topFrom + 1, ...replacement);
	(doc as PmNode).content = content;
}
