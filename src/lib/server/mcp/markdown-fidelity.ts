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

/** Block/inline nodes that do not survive `tiptapJsonToMarkdown` → `markdownToTiptapJson`. */
export const MARKDOWN_LOSSY_NODES = [
	'blockEmbed',
	'blockMath',
	'callout',
	'inlineMath',
	'mention',
] as const;

/** Marks with no Markdown equivalent (comment anchors, underline). */
export const MARKDOWN_LOSSY_MARKS = ['commentMark', 'underline'] as const;

const LOSSY_NODE_SET: ReadonlySet<string> = new Set(MARKDOWN_LOSSY_NODES);
const LOSSY_MARK_SET: ReadonlySet<string> = new Set(MARKDOWN_LOSSY_MARKS);

interface JsonNode {
	type?: unknown;
	marks?: unknown;
	content?: unknown;
}

/**
 * Returns the sorted, de-duplicated names of Markdown-lossy nodes/marks present
 * in `content` (ProseMirror JSON). Empty ⇒ a Markdown round-trip is lossless.
 * Tolerates malformed input (returns what it can find) — it is a guard, never a
 * validator.
 */
export function findLossyNodes(content: unknown): string[] {
	const found = new Set<string>();
	const walk = (node: unknown): void => {
		if (!node || typeof node !== 'object') return;
		const n = node as JsonNode;
		if (typeof n.type === 'string' && LOSSY_NODE_SET.has(n.type)) found.add(n.type);
		if (Array.isArray(n.marks)) {
			for (const mark of n.marks) {
				const type = (mark as JsonNode | null)?.type;
				if (typeof type === 'string' && LOSSY_MARK_SET.has(type)) found.add(type);
			}
		}
		if (Array.isArray(n.content)) for (const child of n.content) walk(child);
	};
	walk(content);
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
export function lossyReplaceMessage(lossy: string[]): string {
	return [
		`Refusing to replace the body: this document contains ${lossy.length} content type(s) that Markdown cannot represent — ${lossy.join(', ')}.`,
		'A full Markdown replace would silently delete them (they are not visible in the Markdown you read either).',
		'Use patch_document for targeted changes, or pass force: true to accept the loss.',
	].join(' ');
}
