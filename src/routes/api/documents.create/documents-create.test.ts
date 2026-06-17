import { describe, it, expect } from 'vitest';
import { CreateDocumentSchema } from '$lib/server/schemas/documents';

describe('CreateDocumentSchema', () => {
	describe('collectionId', () => {
		it('akzeptiert gültige UUID', () => {
			const result = CreateDocumentSchema.safeParse({
				collectionId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
			});
			expect(result.success).toBe(true);
		});

		it('akzeptiert null (kein Pflichtfeld)', () => {
			const result = CreateDocumentSchema.safeParse({ collectionId: null });
			expect(result.success).toBe(true);
		});

		it('akzeptiert undefined (weggelassen)', () => {
			const result = CreateDocumentSchema.safeParse({});
			expect(result.success).toBe(true);
		});

		it('lehnt ungültige UUID ab', () => {
			const result = CreateDocumentSchema.safeParse({ collectionId: 'kein-uuid' });
			expect(result.success).toBe(false);
		});
	});

	describe('parentDocumentId', () => {
		it('akzeptiert null – war der ursprüngliche Bug', () => {
			const result = CreateDocumentSchema.safeParse({
				collectionId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
				parentDocumentId: null,
			});
			expect(result.success).toBe(true);
		});

		it('akzeptiert gültige UUID', () => {
			const result = CreateDocumentSchema.safeParse({
				parentDocumentId: 'b1ffcc00-0d1c-5fg9-cc7e-7cc0ce491b22',
			});
			expect(result.success).toBe(false); // ungültige UUID-Zeichen 'g'
		});

		it('akzeptiert korrekte UUID', () => {
			const result = CreateDocumentSchema.safeParse({
				parentDocumentId: 'b1ffcc00-0d1c-4f99-8c7e-7cc0ce491b22',
			});
			expect(result.success).toBe(true);
		});
	});

	describe('title', () => {
		it('akzeptiert optionalen Titel', () => {
			const result = CreateDocumentSchema.safeParse({ title: 'Mein Dokument' });
			expect(result.success).toBe(true);
		});

		it('lehnt Titel über 255 Zeichen ab', () => {
			const result = CreateDocumentSchema.safeParse({ title: 'x'.repeat(256) });
			expect(result.success).toBe(false);
		});

		it('akzeptiert leeres Objekt (alles optional)', () => {
			const result = CreateDocumentSchema.safeParse({});
			expect(result.success).toBe(true);
		});
	});
});
