/**
 * MCP-A: guards the Markdown bottleneck in the MCP read-modify-write cycle.
 *
 * `get_document` serialises the body to Markdown and `update_document` parses
 * Markdown back — but the editor schema is RICHER than our Markdown dialect.
 * Node types that have no Markdown representation silently disappear on a full
 * body replace, and the client never even saw them. This module names those
 * types so the tools can refuse (or at least disclose) a lossy write.
 *
 * The list is not guesswork: `markdown-fidelity.test.ts` round-trips every
 * entry and asserts it is actually lost, plus a control set that must survive.
 * Extend the Markdown serialiser and the test tells you to shrink this list.
 */

import { markdownToTiptapJson, tiptapJsonToMarkdown } from '#lib/utils/markdown.ts';

/**
 * Block/inline nodes that do not survive `tiptapJsonToMarkdown` →
 * `markdownToTiptapJson`. Emptied by MD-1…MD-9: callouts, math, mentions and
 * embeds now round-trip through real Markdown syntax, so nothing is listed
 * here any more. The self-validating test keeps this honest — an entry that
 * survives the round-trip fails the suite.
 */
export const MARKDOWN_LOSSY_NODES = [] as const;

/**
 * Marks with no Markdown equivalent. Only comment anchors remain: they are
 * position-bound IDs with no textual representation (underline now round-trips
 * as `<u>`).
 */
export const MARKDOWN_LOSSY_MARKS = ['commentMark'] as const;

const LOSSY_NODE_SET: ReadonlySet<string> = new Set(MARKDOWN_LOSSY_NODES);
const LOSSY_MARK_SET: ReadonlySet<string> = new Set(MARKDOWN_LOSSY_MARKS);

interface JsonNode {
	type?: unknown;
	text?: unknown;
	marks?: unknown;
	content?: unknown;
	attrs?: unknown;
}

/** Iterative walk — deeply nested documents must not blow the stack (critic NIEDRIG-1). */
function walkNodes(root: unknown, visit: (node: JsonNode) => void): void {
	const stack: unknown[] = [root];
	while (stack.length > 0) {
		const node = stack.pop();
		if (!node || typeof node !== 'object') continue;
		const n = node as JsonNode;
		visit(n);
		if (Array.isArray(n.content)) {
			for (let i = n.content.length - 1; i >= 0; i -= 1) stack.push(n.content[i]);
		}
	}
}

/**
 * Returns the sorted, de-duplicated names of Markdown-lossy nodes/marks present
 * in `content` (ProseMirror JSON). Empty ⇒ a Markdown round-trip is lossless.
 * Tolerates malformed input (returns what it can find) — it is a guard, never a
 * validator.
 */
export function findLossyNodes(content: unknown): string[] {
	const found = new Set<string>();
	walkNodes(content, (n) => {
		if (typeof n.type === 'string' && LOSSY_NODE_SET.has(n.type)) found.add(n.type);
		if (Array.isArray(n.marks)) {
			for (const mark of n.marks) {
				const type = (mark as JsonNode | null)?.type;
				if (typeof type === 'string' && LOSSY_MARK_SET.has(type)) found.add(type);
			}
		}
	});
	return [...found].sort();
}

/** True when the body can be Markdown-round-tripped without losing nodes. */
export function isMarkdownLossless(content: unknown): boolean {
	return findLossyNodes(content).length === 0;
}

/**
 * The refusal message for a lossy full-body replace. Written for an LLM client:
 * it names what would be destroyed and the two ways forward.
 */
export function lossyReplaceMessage(fidelity: MarkdownFidelity): string {
	const what =
		fidelity.missingTypes.length > 0
			? `content Markdown cannot represent (${fidelity.missingTypes.join(', ')})`
			: 'content that changes shape when parsed back from Markdown';
	return [
		`Refusing to replace the body: a Markdown round-trip of this document is lossy — it holds ${what}${fidelity.textLoss ? ', and visible text would be dropped' : ''}.`,
		'You would not see the difference in the Markdown you read, so the loss would be silent.',
		'Use patch_document for targeted changes, or pass force: true to accept the loss.',
	].join(' ');
}

/** What a Markdown round-trip would do to a body. */
export interface MarkdownFidelity {
	/** True when the body survives `toMarkdown → fromMarkdown` unchanged. */
	lossless: boolean;
	/** Node/mark types that disappear (named for the caller's error message). */
	missingTypes: string[];
	/** True when visible TEXT would be lost — e.g. cells dropped by a colspan. */
	textLoss: boolean;
}

/**
 * Measures the real damage instead of trusting a hand-kept type list: runs the
 * body through the actual round-trip and compares. This is what catches the
 * cases a type list cannot see (critic HOCH-1) — merged table cells whose text
 * vanishes, block content flattened inside a cell, attributes silently reset —
 * as well as prose that would GAIN structure ("# note" becoming a heading).
 *
 * Best effort by design: a broken round-trip counts as lossy, never as safe.
 */
/**
 * Types whose appearance signals that plain prose was reinterpreted as
 * structure. Deliberately excludes `paragraph`/`text`, which the parser adds as
 * pure wrapping.
 */
const MEANINGFUL_STRUCTURE: ReadonlySet<string> = new Set([
	'heading',
	'bulletList',
	'orderedList',
	'taskList',
	'blockquote',
	'codeBlock',
	'table',
	'horizontalRule',
	'image',
	'mermaidBlock',
	// MD-1…MD-6: these now have a Markdown syntax, so prose can turn INTO them.
	'callout',
	'blockMath',
	'inlineMath',
	'mention',
	'blockEmbed',
	'linkCard',
]);

/** Wrapper types whose count naturally shifts; never a finding on their own. */
const NOISE_TYPES: ReadonlySet<string> = new Set(['text', 'paragraph']);

/**
 * Attributes whose value IS content. A change here is data loss even when every
 * node type and all visible text still match.
 */
const CONTENT_ATTRIBUTES: ReadonlySet<string> = new Set([
	'latex',
	'src',
	'source',
	'href',
	'id',
	'label',
	'language',
	'url',
	// Image alt text and link/image titles are content too — markdown-it drops
	// bracket escapes inside an alt, and that must not read as "lossless".
	'alt',
	'title',
]);

/** Collects `type:attr=value` fingerprints for every content-bearing attribute. */
function attributeFingerprints(content: unknown): Map<string, number> {
	const counts = new Map<string, number>();
	walkNodes(content, (n) => {
		if (typeof n.type !== 'string') return;
		const attrs = n.attrs;
		if (!attrs || typeof attrs !== 'object') return;
		for (const [key, value] of Object.entries(attrs as Record<string, unknown>)) {
			if (!CONTENT_ATTRIBUTES.has(key)) continue;
			if (value === null || value === undefined || value === '') continue;
			const fp = `${n.type}:${key}=${String(value)}`;
			counts.set(fp, (counts.get(fp) ?? 0) + 1);
		}
	});
	return counts;
}

/** Node types that lost or changed a content-bearing attribute value. */
function changedAttributeTypes(before: unknown, after: unknown): string[] {
	const afterCounts = attributeFingerprints(after);
	const changed = new Set<string>();
	for (const [fp, count] of attributeFingerprints(before)) {
		if ((afterCounts.get(fp) ?? 0) < count) changed.add(fp.split(':')[0] ?? fp);
	}
	return [...changed];
}

export function analyzeMarkdownFidelity(content: unknown): MarkdownFidelity {
	const missingTypes = findLossyNodes(content);
	if (!content || typeof content !== 'object') {
		return { lossless: missingTypes.length === 0, missingTypes, textLoss: false };
	}
	let roundTripped: unknown;
	try {
		roundTripped = markdownToTiptapJson(tiptapJsonToMarkdown(content as object));
	} catch {
		// Cannot verify → treat as lossy (fail-closed).
		return { lossless: false, missingTypes, textLoss: false };
	}
	const before = typeCounts(content);
	const after = typeCounts(roundTripped);
	for (const [type, count] of before) {
		if ((after.get(type) ?? 0) < count) missingTypes.push(type);
	}
	// Attributes carry content the text comparison cannot see: `latex` on a
	// formula, `src` on an image or embed, `source` on a diagram. Without this,
	// a destroyed LaTeX term is reported as lossless (critic HIGH-2).
	for (const type of changedAttributeTypes(content, roundTripped)) missingTypes.push(type);
	const textLoss = plainText(content) !== plainText(roundTripped);
	// Structure GAINED means prose was reinterpreted ("# note" becoming a
	// heading). Only count types that carry meaning — a `paragraph` appearing is
	// harmless ProseMirror wrapping (a top-level image is always wrapped), and
	// counting it blocked every document that merely contains an image.
	const structureAdded = [...after].some(
		([type, count]) => MEANINGFUL_STRUCTURE.has(type) && count > (before.get(type) ?? 0)
	);
	// `text`/`paragraph` only ever appear here through wrapper merges; naming
	// them in the LLM-facing error message is pure noise (critic LOW-1).
	const unique = [...new Set(missingTypes)].filter((t) => !NOISE_TYPES.has(t)).sort();
	return {
		lossless: unique.length === 0 && !textLoss && !structureAdded,
		missingTypes: unique,
		textLoss,
	};
}

/** Counts every node and mark type in a document. */
function typeCounts(content: unknown): Map<string, number> {
	const counts = new Map<string, number>();
	const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
	walkNodes(content, (n) => {
		if (typeof n.type === 'string') bump(n.type);
		if (Array.isArray(n.marks)) {
			for (const mark of n.marks) {
				const type = (mark as JsonNode | null)?.type;
				if (typeof type === 'string') bump(type);
			}
		}
	});
	return counts;
}

/** All text of a document, whitespace-normalised for comparison. */
function plainText(content: unknown): string {
	const parts: string[] = [];
	walkNodes(content, (n) => {
		if (typeof n.text === 'string') parts.push(n.text);
	});
	return parts.join(' ').replace(/\s+/g, ' ').trim();
}
