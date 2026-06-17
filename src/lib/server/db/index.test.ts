import { describe, expect, it } from 'vitest';
import { firstRowOrThrow, RowExpectedError } from './index';

describe('firstRowOrThrow', () => {
	it('returns the first row of a non-empty array', () => {
		const rows = [{ id: 'a' }, { id: 'b' }];
		expect(firstRowOrThrow(rows, 'test')).toEqual({ id: 'a' });
	});

	it('narrows the type to T (not T | undefined)', () => {
		const rows: { id: string }[] = [{ id: 'a' }];
		const row = firstRowOrThrow(rows, 'test');
		// If the helper does its job, this assignment compiles without `!`.
		const id: string = row.id;
		expect(id).toBe('a');
	});

	it('throws RowExpectedError on empty array with the context in the message', () => {
		expect(() => firstRowOrThrow([], 'createCollection')).toThrow(RowExpectedError);
		try {
			firstRowOrThrow([], 'createCollection');
		} catch (err) {
			expect(err).toBeInstanceOf(RowExpectedError);
			expect((err as RowExpectedError).context).toBe('createCollection');
			expect((err as Error).message).toMatch(/createCollection/);
		}
	});

	it('treats an explicit undefined entry as missing', () => {
		// Drizzle returns plain arrays, but defensive: `[undefined]` is still
		// a "nothing useful" outcome from a type-safety standpoint.
		expect(() => firstRowOrThrow([undefined as unknown as object], 'edge')).toThrow(
			RowExpectedError
		);
	});

	it('preserves a falsy-but-defined first row (e.g. 0, empty string)', () => {
		expect(firstRowOrThrow([0], 'numeric')).toBe(0);
		expect(firstRowOrThrow([''], 'string')).toBe('');
		expect(firstRowOrThrow([false], 'bool')).toBe(false);
	});
});
