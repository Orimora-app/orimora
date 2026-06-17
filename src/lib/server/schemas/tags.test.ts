import { describe, it, expect } from 'vitest';
import { CreateTagSchema, UpdateTagSchema } from './tags';

describe('CreateTagSchema', () => {
	it('accepts name only', () => {
		const r = CreateTagSchema.safeParse({ name: '  Beta  ' });
		expect(r.success).toBe(true);
		if (r.success) expect(r.data.color).toBeUndefined();
	});

	it('accepts valid hex color', () => {
		const r = CreateTagSchema.safeParse({ name: 'a', color: '#AABBCC' });
		expect(r.success).toBe(true);
		if (r.success) expect(r.data.color).toBe('#aabbcc');
	});

	it('rejects invalid color', () => {
		const r = CreateTagSchema.safeParse({ name: 'a', color: 'red' });
		expect(r.success).toBe(false);
	});
});

describe('UpdateTagSchema', () => {
	it('accepts null color', () => {
		const r = UpdateTagSchema.safeParse({
			id: '00000000-0000-4000-8000-000000000001',
			color: null,
		});
		expect(r.success).toBe(true);
	});

	it('accepts hex color', () => {
		const r = UpdateTagSchema.safeParse({
			id: '00000000-0000-4000-8000-000000000001',
			color: '#ff00ff',
		});
		expect(r.success).toBe(true);
		if (r.success) expect(r.data.color).toBe('#ff00ff');
	});
});
