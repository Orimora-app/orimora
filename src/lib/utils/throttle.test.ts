import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { throttle } from './throttle';

describe('throttle', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('fires on the leading edge immediately', () => {
		const fn = vi.fn();
		const t = throttle(fn, 100);
		t('a');
		expect(fn).toHaveBeenCalledTimes(1);
		expect(fn).toHaveBeenCalledWith('a');
	});

	it('coalesces a burst to one leading + one trailing call', () => {
		const fn = vi.fn();
		const t = throttle(fn, 100);
		t('a'); // leading → fires now
		t('b');
		t('c'); // within window → pending
		expect(fn).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(100); // trailing → fires latest
		expect(fn).toHaveBeenCalledTimes(2);
		expect(fn).toHaveBeenLastCalledWith('c');
	});

	it('keeps firing at the rate limit during a continuous stream', () => {
		const fn = vi.fn();
		const t = throttle(fn, 100);
		for (let i = 0; i < 10; i++) {
			t(i);
			vi.advanceTimersByTime(50); // a call every 50ms over 500ms
		}
		// leading + ~one per 100ms window → far fewer than 10, but not zero
		expect(fn.mock.calls.length).toBeGreaterThan(2);
		expect(fn.mock.calls.length).toBeLessThan(10);
	});

	it('flush() runs a pending trailing call immediately', () => {
		const fn = vi.fn();
		const t = throttle(fn, 100);
		t('a'); // leading
		t('b'); // pending
		t.flush();
		expect(fn).toHaveBeenLastCalledWith('b');
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(2); // no extra trailing fire
	});

	it('cancel() drops a pending trailing call', () => {
		const fn = vi.fn();
		const t = throttle(fn, 100);
		t('a'); // leading
		t('b'); // pending
		t.cancel();
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
	});
});
