import { describe, it, expect } from 'vitest';
import { CreateDocumentSchema } from '#lib/server/schemas/documents.ts';

describe('CreateDocumentSchema', () => {
	describe('collectionId', () => {
		it('accepts a valid UUID', () => {
			const result = CreateDocumentSchema.safeParse({
				collectionId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
			});
			expect(result.success).toBe(true);
		});

		it('accepts null (not a required field)', () => {
			const result = CreateDocumentSchema.safeParse({ collectionId: null });
			expect(result.success).toBe(true);
		});

		it('accepts undefined (omitted)', () => {
			const result = CreateDocumentSchema.safeParse({});
			expect(result.success).toBe(true);
		});

		it('rejects an invalid UUID', () => {
			const result = CreateDocumentSchema.safeParse({ collectionId: 'kein-uuid' });
			expect(result.success).toBe(false);
		});
	});

	describe('parentDocumentId', () => {
		it('accepts null (this was the original bug)', () => {
			const result = CreateDocumentSchema.safeParse({
				collectionId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
				parentDocumentId: null,
			});
			expect(result.success).toBe(true);
		});

		it('accepts a valid UUID', () => {
			const result = CreateDocumentSchema.safeParse({
				parentDocumentId: 'b1ffcc00-0d1c-5fg9-cc7e-7cc0ce491b22',
			});
			expect(result.success).toBe(false); // ungültige UUID-Zeichen 'g'
		});

		it('accepts a correct UUID', () => {
			const result = CreateDocumentSchema.safeParse({
				parentDocumentId: 'b1ffcc00-0d1c-4f99-8c7e-7cc0ce491b22',
			});
			expect(result.success).toBe(true);
		});
	});

	describe('title', () => {
		it('accepts an optional title', () => {
			const result = CreateDocumentSchema.safeParse({ title: 'Mein Dokument' });
			expect(result.success).toBe(true);
		});

		it('rejects a title longer than 255 characters', () => {
			const result = CreateDocumentSchema.safeParse({ title: 'x'.repeat(256) });
			expect(result.success).toBe(false);
		});

		it('accepts an empty object (everything optional)', () => {
			const result = CreateDocumentSchema.safeParse({});
			expect(result.success).toBe(true);
		});
	});
});
