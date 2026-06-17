/**
 * Unit tests for the cursor-pagination helper (F-03-013).
 *
 * Covers:
 *   - Encode / decode round-trip lossless
 *   - Decode rejects malformed cursors (bad base64, bad JSON, schema-mismatch)
 *   - Decode error message is opaque (does not leak the underlying cause)
 *   - `buildPage` look-ahead detection (last page vs. has-more)
 *   - `buildPage` cursor extraction only fires when there IS a next page
 *   - Constant invariants (DEFAULT_LIMIT, MAX_LIMIT)
 */

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import {
	encodeCursor,
	decodeCursor,
	buildPage,
	MalformedCursorError,
	DEFAULT_LIMIT,
	MAX_LIMIT,
	paginationQueryShape,
	type PaginatedResponse,
} from './cursor-pagination';

describe('cursor-pagination', () => {
	describe('encodeCursor / decodeCursor', () => {
		const schema = z.object({ s: z.number(), c: z.string(), i: z.string() });

		it('round-trips an object losslessly', () => {
			const payload = { s: 100, c: '2026-01-15T10:30:00.000Z', i: 'abc-123' };
			const encoded = encodeCursor(payload);
			expect(typeof encoded).toBe('string');
			expect(encoded.length).toBeGreaterThan(0);
			const decoded = decodeCursor(encoded, schema);
			expect(decoded).toEqual(payload);
		});

		it('produces a URL-safe (base64url) string with no padding chars', () => {
			// Pick a payload whose JSON representation contains characters
			// that would round-trip to '+' or '/' in standard base64.
			const payload = { s: 0, c: '?<>+/=', i: 'tilde~slash' };
			const encoded = encodeCursor(payload);
			expect(encoded).not.toContain('+');
			expect(encoded).not.toContain('/');
			expect(encoded).not.toContain('=');
		});

		it('rejects an empty string with MalformedCursorError', () => {
			// Empty string decodes to empty JSON which fails JSON.parse.
			expect(() => decodeCursor('', schema)).toThrow(MalformedCursorError);
		});

		it('rejects garbage that is not valid base64url + JSON', () => {
			// `!!!` is not valid base64url AND its decoded bytes are not JSON.
			expect(() => decodeCursor('!!!notbase64!!!', schema)).toThrow(MalformedCursorError);
		});

		it('rejects valid base64 of non-JSON text', () => {
			const enc = Buffer.from('not json at all', 'utf8').toString('base64url');
			expect(() => decodeCursor(enc, schema)).toThrow(MalformedCursorError);
		});

		it('rejects valid JSON that fails the schema', () => {
			const enc = encodeCursor({ wrong: 'shape' });
			expect(() => decodeCursor(enc, schema)).toThrow(MalformedCursorError);
		});

		it('rejects partial schema match (missing required field)', () => {
			const enc = encodeCursor({ s: 1, c: '2026-01-01' });
			expect(() => decodeCursor(enc, schema)).toThrow(MalformedCursorError);
		});

		it('error message is opaque (does not leak the underlying reason)', () => {
			// Two completely different failure modes — both must surface the
			// same public message. Leaking "JSON parse error" vs. "schema
			// mismatch" lets attackers fingerprint the cursor format.
			let msg1 = '';
			try {
				decodeCursor('!!!', schema);
			} catch (err) {
				msg1 = (err as Error).message;
			}
			let msg2 = '';
			try {
				decodeCursor(encodeCursor({ wrong: 'shape' }), schema);
			} catch (err) {
				msg2 = (err as Error).message;
			}
			expect(msg1).toBe('Invalid pagination cursor.');
			expect(msg2).toBe('Invalid pagination cursor.');
		});

		it('preserves the underlying cause on `error.cause` for server logs', () => {
			try {
				decodeCursor(encodeCursor({ wrong: 'shape' }), schema);
				expect.fail('expected throw');
			} catch (err) {
				expect(err).toBeInstanceOf(MalformedCursorError);
				expect((err as MalformedCursorError).cause).toBeInstanceOf(Error);
			}
		});

		it('round-trips a payload containing unicode and special chars', () => {
			const payload = { s: -42, c: 'rödel-kafé-😀', i: 'ümlaut' };
			expect(decodeCursor(encodeCursor(payload), schema)).toEqual(payload);
		});
	});

	describe('buildPage', () => {
		const cursorOf = (row: { id: string }) => ({ id: row.id });

		it('returns nextCursor=null when fewer than limit rows fetched (no look-ahead row)', () => {
			const rows = [{ id: 'a' }, { id: 'b' }];
			const page = buildPage(rows, 10, cursorOf);
			expect(page.items).toEqual(rows);
			expect(page.nextCursor).toBeNull();
			expect(page.limit).toBe(10);
		});

		it('returns nextCursor=null when exactly limit rows fetched (no look-ahead row)', () => {
			// 5 rows fetched with limit 5 → no +1 → last page.
			const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
			const page = buildPage(rows, 5, cursorOf);
			expect(page.items).toHaveLength(5);
			expect(page.nextCursor).toBeNull();
		});

		it('drops the +1 look-ahead row and emits cursor when there is more', () => {
			// 6 rows fetched with limit 5 → +1 indicates "has more".
			// Items returned = 5, cursor encodes the LAST returned row (NOT
			// the look-ahead row) so the next page starts with the
			// look-ahead row.
			const rows = [
				{ id: 'a' },
				{ id: 'b' },
				{ id: 'c' },
				{ id: 'd' },
				{ id: 'e' },
				{ id: 'f' },
			];
			const page = buildPage(rows, 5, cursorOf);
			expect(page.items).toHaveLength(5);
			expect(page.items[page.items.length - 1]?.id).toBe('e');
			expect(page.nextCursor).not.toBeNull();
			// Round-trip the cursor: should decode to row 'e' (NOT 'f').
			const decoded = decodeCursor(page.nextCursor!, z.object({ id: z.string() }));
			expect(decoded.id).toBe('e');
		});

		it('does NOT call cursorFromRow when on the last page', () => {
			// Optimisation: cursor encoding cost is paid only when a
			// follow-up page actually exists.
			const cursorFn = vi.fn(cursorOf);
			buildPage([{ id: 'a' }], 10, cursorFn);
			expect(cursorFn).not.toHaveBeenCalled();
		});

		it('handles empty result set gracefully', () => {
			const page = buildPage([], 50, cursorOf);
			expect(page.items).toEqual([]);
			expect(page.nextCursor).toBeNull();
			expect(page.limit).toBe(50);
		});

		it('shape conforms to PaginatedResponse interface', () => {
			const page: PaginatedResponse<{ id: string }> = buildPage([{ id: 'a' }], 10, cursorOf);
			// Compile-time assertion via type annotation; runtime sanity:
			expect(page).toHaveProperty('items');
			expect(page).toHaveProperty('limit');
			expect(page).toHaveProperty('nextCursor');
		});
	});

	describe('paginationQueryShape (Zod splice)', () => {
		const schema = z.object({ ...paginationQueryShape });

		it('coerces string limit from URL query to number', () => {
			const r = schema.safeParse({ limit: '25' });
			expect(r.success).toBe(true);
			if (r.success) expect(r.data.limit).toBe(25);
		});

		it('defaults limit to DEFAULT_LIMIT when absent', () => {
			const r = schema.safeParse({});
			expect(r.success).toBe(true);
			if (r.success) expect(r.data.limit).toBe(DEFAULT_LIMIT);
		});

		it('rejects limit > MAX_LIMIT', () => {
			const r = schema.safeParse({ limit: String(MAX_LIMIT + 1) });
			expect(r.success).toBe(false);
		});

		it('rejects limit < 1', () => {
			expect(schema.safeParse({ limit: '0' }).success).toBe(false);
			expect(schema.safeParse({ limit: '-5' }).success).toBe(false);
		});

		it('rejects non-integer limit', () => {
			expect(schema.safeParse({ limit: '5.5' }).success).toBe(false);
		});

		it('rejects non-numeric limit', () => {
			expect(schema.safeParse({ limit: 'abc' }).success).toBe(false);
		});

		it('accepts cursor up to 2048 chars', () => {
			expect(schema.safeParse({ cursor: 'a'.repeat(2048) }).success).toBe(true);
			expect(schema.safeParse({ cursor: 'a'.repeat(2049) }).success).toBe(false);
		});
	});

	describe('constants', () => {
		it('DEFAULT_LIMIT is sane (≤ MAX_LIMIT, > 0)', () => {
			expect(DEFAULT_LIMIT).toBeGreaterThan(0);
			expect(DEFAULT_LIMIT).toBeLessThanOrEqual(MAX_LIMIT);
		});

		it('MAX_LIMIT does not exceed audit-budget (200 rows / list response)', () => {
			expect(MAX_LIMIT).toBeLessThanOrEqual(200);
		});
	});
});
