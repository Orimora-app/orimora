import { describe, it, expect } from 'vitest';
import { CreateCollectionSchema } from '#lib/server/schemas/collections.ts';

describe('CreateCollectionSchema', () => {
	it('accepts minimal input (name only)', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'Engineering' });
		expect(result.success).toBe(true);
		expect(result.data?.name).toBe('Engineering');
	});

	it('trims whitespace from the name', () => {
		const result = CreateCollectionSchema.safeParse({ name: '  Engineering  ' });
		expect(result.success).toBe(true);
		expect(result.data?.name).toBe('Engineering');
	});

	it('rejects an empty name', () => {
		const result = CreateCollectionSchema.safeParse({ name: '' });
		expect(result.success).toBe(false);
	});

	it('rejects a name longer than 100 characters', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'x'.repeat(101) });
		expect(result.success).toBe(false);
	});

	it('accepts a valid hex color', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'Docs', color: '#3b82f6' });
		expect(result.success).toBe(true);
	});

	it('accepts an uppercase hex color', () => {
		const result = CreateCollectionSchema.safeParse({ name: 'Docs', color: '#3B82F6' });
		expect(result.success).toBe(true);
	});

	it('rejects an invalid color format', () => {
		const resultShort = CreateCollectionSchema.safeParse({ name: 'Docs', color: '#fff' });
		expect(resultShort.success).toBe(false);

		const resultNamed = CreateCollectionSchema.safeParse({ name: 'Docs', color: 'blue' });
		expect(resultNamed.success).toBe(false);
	});

	it('accepts a description up to 500 characters', () => {
		const result = CreateCollectionSchema.safeParse({
			name: 'Docs',
			description: 'x'.repeat(500),
		});
		expect(result.success).toBe(true);
	});

	it('rejects a description longer than 500 characters', () => {
		const result = CreateCollectionSchema.safeParse({
			name: 'Docs',
			description: 'x'.repeat(501),
		});
		expect(result.success).toBe(false);
	});
});
