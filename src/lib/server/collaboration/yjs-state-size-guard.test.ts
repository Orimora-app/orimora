import { describe, it, expect } from 'vitest';
import { checkYjsStateSize } from './yjs-state-size-guard';

describe('checkYjsStateSize (F-07-004)', () => {
	it('passes when buffer is exactly at the limit (boundary)', () => {
		const buf = Buffer.alloc(1024);
		const result = checkYjsStateSize(buf, 1024);
		expect(result).toEqual({ ok: true, size: 1024, limit: 1024 });
	});

	it('rejects when buffer is one byte over the limit', () => {
		const buf = Buffer.alloc(1025);
		const result = checkYjsStateSize(buf, 1024);
		expect(result.ok).toBe(false);
		expect(result.size).toBe(1025);
	});

	it('passes when buffer is well below the limit', () => {
		const buf = Buffer.alloc(100);
		const result = checkYjsStateSize(buf, 8 * 1024 * 1024);
		expect(result.ok).toBe(true);
	});

	it('passes empty buffer (zero bytes is always under any positive limit)', () => {
		const buf = Buffer.alloc(0);
		const result = checkYjsStateSize(buf, 1);
		expect(result.ok).toBe(true);
		expect(result.size).toBe(0);
	});

	it('treats maxBytes=0 as "validation disabled" (opt-out)', () => {
		const buf = Buffer.alloc(10 * 1024 * 1024);
		const result = checkYjsStateSize(buf, 0);
		expect(result.ok).toBe(true);
	});

	it('treats negative maxBytes as "validation disabled" (defensive)', () => {
		const buf = Buffer.alloc(1);
		const result = checkYjsStateSize(buf, -1);
		expect(result.ok).toBe(true);
	});

	it('accepts Uint8Array (Hocuspocus documented type)', () => {
		const arr = new Uint8Array(100);
		const result = checkYjsStateSize(arr, 50);
		expect(result.ok).toBe(false);
		expect(result.size).toBe(100);
	});
});
