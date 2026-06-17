import { describe, it, expect } from 'vitest';
import { CreateCollectionSchema } from '$lib/server/schemas/collections';

describe('CreateCollectionSchema', () => {
	it('akzeptiert minimalen Input (nur Name)', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'Engineering' });
		expect(result.success).toBe(true);
		expect(result.data?.name).toBe('Engineering');
	});

	it('trimmt Whitespace aus Name', () => {
		const result = CreateCollectionSchema.safeParse({ name: '  Engineering  ' });
		expect(result.success).toBe(true);
		expect(result.data?.name).toBe('Engineering');
	});

	it('lehnt leeren Namen ab', () => {
		const result = CreateCollectionSchema.safeParse({ name: '' });
		expect(result.success).toBe(false);
	});

	it('lehnt Namen über 100 Zeichen ab', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'x'.repeat(101) });
		expect(result.success).toBe(false);
	});

	it('akzeptiert gültige Hex-Farbe', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'Docs', color: '#3b82f6' });
		expect(result.success).toBe(true);
	});

	it('akzeptiert Hex-Farbe in Großbuchstaben', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'Docs', color: '#3B82F6' });
		expect(result.success).toBe(true);
	});

	it('lehnt ungültiges Farbformat ab', () => {
		const resultShort = CreateCollectionSchema.safeParse({ name: 'Docs', color: '#fff' });
		expect(resultShort.success).toBe(false);

		const resultNamed = CreateCollectionSchema.safeParse({ name: 'Docs', color: 'blue' });
		expect(resultNamed.success).toBe(false);
	});

	it('akzeptiert Beschreibung bis 500 Zeichen', () => {
		const result = CreateCollectionSchema.safeParse({
			name: 'Docs',
			description: 'x'.repeat(500),
		});
		expect(result.success).toBe(true);
	});

	it('lehnt Beschreibung über 500 Zeichen ab', () => {
		const result = CreateCollectionSchema.safeParse({
			name: 'Docs',
			description: 'x'.repeat(501),
		});
		expect(result.success).toBe(false);
	});
});
