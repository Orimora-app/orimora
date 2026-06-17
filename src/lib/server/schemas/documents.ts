import { z } from 'zod';

// ── Content bounds (M-2) ───────────────────────────────────────────────────────
//
// The Tiptap `content` / `text` fields were previously accepted as
// arbitrary-size JSON / strings. The only backstop was adapter-node's
// `BODY_SIZE_LIMIT` (~512 KB, env-configurable). These values are re-serialized
// (backlinks), Markdown-converted (export) and diffed (revisions), so an
// unbounded or pathologically nested payload is a CPU/memory DoS vector. The
// limits below put an explicit, application-layer ceiling on every write path
// regardless of how `BODY_SIZE_LIMIT` is configured.

/** Maximum plain-text length (≈2 MB of text). */
export const MAX_DOCUMENT_TEXT_LENGTH = 2_000_000;
/** Maximum serialized size of the Tiptap `content` JSON document. */
export const MAX_DOCUMENT_CONTENT_BYTES = 4_000_000;
/** Maximum nesting depth of the `content` JSON (stack / ReDoS guard). */
export const MAX_DOCUMENT_CONTENT_DEPTH = 100;

/**
 * Validates a Tiptap content value against the size + depth bounds. Returns an
 * error message string when a bound is exceeded, or `null` when within limits.
 * Depth is checked iteratively (no recursion) so a deeply-nested input cannot
 * itself blow the stack during validation.
 */
export function checkDocumentContentBounds(value: unknown): string | null {
	let serialized: string;
	try {
		serialized = JSON.stringify(value) ?? '';
	} catch {
		return 'content is not serializable';
	}
	if (serialized.length > MAX_DOCUMENT_CONTENT_BYTES) {
		return `content exceeds the maximum size of ${MAX_DOCUMENT_CONTENT_BYTES} bytes`;
	}

	const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 1 }];
	while (stack.length > 0) {
		const { node, depth } = stack.pop()!;
		if (depth > MAX_DOCUMENT_CONTENT_DEPTH) {
			return `content nesting exceeds the maximum depth of ${MAX_DOCUMENT_CONTENT_DEPTH}`;
		}
		if (node !== null && typeof node === 'object') {
			for (const child of Object.values(node as Record<string, unknown>)) {
				if (child !== null && typeof child === 'object') {
					stack.push({ node: child, depth: depth + 1 });
				}
			}
		}
	}
	return null;
}

/** Reusable bounded plain-text field. */
export const documentTextSchema = z
	.string()
	.max(MAX_DOCUMENT_TEXT_LENGTH, `text exceeds ${MAX_DOCUMENT_TEXT_LENGTH} characters`);

/**
 * Reusable bounded Tiptap content field. Accepts any object shape (Tiptap nodes
 * are validated structurally by the editor / converters), but enforces the size
 * and depth ceilings above.
 */
export const documentContentSchema = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
	const err = checkDocumentContentBounds(value);
	if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
});

/**
 * Bounded variant for the public API where `content` arrives as `unknown` (the
 * v1 surface accepts either Markdown `text` or raw Tiptap JSON). Non-object
 * values pass through untouched here and are normalized downstream.
 */
export const documentContentUnknownSchema = z.unknown().superRefine((value, ctx) => {
	if (value === undefined || value === null || typeof value !== 'object') return;
	const err = checkDocumentContentBounds(value);
	if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err });
});

export const CreateDocumentSchema = z.object({
	collectionId: z.string().uuid().optional().nullable(),
	parentDocumentId: z.string().uuid().optional().nullable(),
	title: z.string().max(255).optional(),
	templateId: z.string().uuid().optional(),
});

export const UpdateDocumentSchema = z.object({
	id: z.string().uuid(),
	title: z.string().max(255).optional(),
	/** Single emoji/glyph shown in the title and doctree. `null` clears it. */
	emoji: z.string().max(32).nullable().optional(),
	content: documentContentSchema.optional(),
	text: documentTextSchema.optional(),
	fullWidth: z.boolean().optional(),
});

export const DeleteDocumentSchema = z.object({
	id: z.string().uuid(),
});

export const RestoreDocumentSchema = z.object({
	id: z.string().uuid(),
	/** When set, restores document body/title from this revision (not trash restore). */
	revisionId: z.string().uuid().optional(),
});
