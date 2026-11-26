/**
 * M-2 — document content/text size & depth bounds.
 */
import { describe, it, expect } from 'vitest';
import {
	checkDocumentContentBounds,
	documentContentSchema,
	documentTextSchema,
	UpdateDocumentSchema,
	MAX_DOCUMENT_TEXT_LENGTH,
	MAX_DOCUMENT_CONTENT_DEPTH,
} from './documents';

describe('document content bounds (M-2)', () => {
	describe('checkDocumentContentBounds', () => {
		it('accepts a normal Tiptap document', () => {
			const doc = {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }] }],
			};
			expect(checkDocumentContentBounds(doc)).toBeNull();
		});

		it('rejects content nested beyond the depth limit', () => {
			// Build a chain deeper than MAX_DOCUMENT_CONTENT_DEPTH.
			let node: Record<string, unknown> = { type: 'text' };
			for (let i = 0; i < MAX_DOCUMENT_CONTENT_DEPTH + 5; i++) {
				node = { type: 'wrap', content: [node] };
			}
			expect(checkDocumentContentBounds(node)).toMatch(/depth/);
		});

		it('rejects content exceeding the serialized size limit', () => {
			const huge = { type: 'doc', text: 'x'.repeat(5_000_000) };
			expect(checkDocumentContentBounds(huge)).toMatch(/size/);
		});
	});

	describe('zod field schemas', () => {
		it('documentTextSchema rejects over-long text', () => {
			const ok = documentTextSchema.safeParse('short');
			expect(ok.success).toBe(true);
			const tooLong = documentTextSchema.safeParse('x'.repeat(MAX_DOCUMENT_TEXT_LENGTH + 1));
			expect(tooLong.success).toBe(false);
		});

		it('documentContentSchema accepts a small object and rejects an oversized one', () => {
			expect(documentContentSchema.safeParse({ type: 'doc' }).success).toBe(true);
			const big = { type: 'doc', blob: 'y'.repeat(5_000_000) };
			expect(documentContentSchema.safeParse(big).success).toBe(false);
		});

		it('UpdateDocumentSchema carries no body: content and text are dropped', () => {
			// Design v3: the body reaches the server only over the collaboration
			// connection. An old client that still sends it must not write it.
			const parsed = UpdateDocumentSchema.safeParse({
				id: '11111111-1111-4111-8111-111111111111',
				content: { type: 'doc' },
				text: 'z'.repeat(MAX_DOCUMENT_TEXT_LENGTH + 1),
			});
			expect(parsed.success).toBe(true);
			expect(parsed.data).not.toHaveProperty('content');
			expect(parsed.data).not.toHaveProperty('text');
		});

		it('UpdateDocumentSchema accepts an emoji and an explicit null to clear it', () => {
			const id = '11111111-1111-4111-8111-111111111111';
			expect(UpdateDocumentSchema.safeParse({ id, emoji: '📝' }).success).toBe(true);
			expect(UpdateDocumentSchema.safeParse({ id, emoji: null }).success).toBe(true);
			// Omitting emoji must stay valid (partial update of other fields).
			expect(UpdateDocumentSchema.safeParse({ id, title: 'x' }).success).toBe(true);
			// Over-long emoji string is rejected.
			expect(UpdateDocumentSchema.safeParse({ id, emoji: 'x'.repeat(33) }).success).toBe(
				false
			);
		});
	});
});
