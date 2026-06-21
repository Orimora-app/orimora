import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { debounce } from './debounce';

describe('debounce', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('calls fn once after the delay, not before', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d();
		d();
		d();
		expect(fn).not.toHaveBeenCalled();
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('resets the timer on each call (trailing edge)', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d();
		vi.advanceTimersByTime(60);
		d(); // resets the 100ms window
		vi.advanceTimersByTime(60);
		expect(fn).not.toHaveBeenCalled(); // 120ms wall time, but only 60ms since reset
		vi.advanceTimersByTime(40);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('invokes with the latest arguments', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d('a');
		d('b');
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledWith('b');
	});

	it('fires again for a call made after the previous one resolved', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d();
		vi.advanceTimersByTime(100);
		d();
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(2);
	});

	it('flush() runs a pending call immediately with the latest args', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d('a');
		d('b');
		d.flush();
		expect(fn).toHaveBeenCalledTimes(1);
		expect(fn).toHaveBeenCalledWith('b');
		// the timer is cleared — no double-fire when the window would have elapsed
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('flush() is a no-op when nothing is pending', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d.flush();
		expect(fn).not.toHaveBeenCalled();
	});

	it('cancel() drops a pending call', () => {
		const fn = vi.fn();
		const d = debounce(fn, 100);
		d('x');
		d.cancel();
		vi.advanceTimersByTime(100);
		expect(fn).not.toHaveBeenCalled();
	});
});
