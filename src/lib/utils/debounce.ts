/**
 * Debounce — returns a function that delays calling `fn` until `ms` have elapsed
 * since the last invocation (trailing edge). Each call resets the timer and the
 * latest arguments win.
 *
 * The returned function also exposes:
 *  - `flush()`  — run a pending call immediately (e.g. on unmount/navigation so a
 *                 last change isn't lost), then clear the timer.
 *  - `cancel()` — drop any pending call without running it.
 *
 * Pure timing util, no DOM — unit-tested with fake timers.
 */
export type Debounced<T extends (...args: never[]) => unknown> = T & {
	flush(): void;
	cancel(): void;
};

export function debounce<T extends (...args: never[]) => unknown>(fn: T, ms: number): Debounced<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: Parameters<T> | undefined;

	const wrapped = ((...args: Parameters<T>) => {
		pending = args;
		clearTimeout(timer);
		timer = setTimeout(() => {
			timer = undefined;
			pending = undefined;
			fn(...args);
		}, ms);
	}) as Debounced<T>;

	wrapped.flush = () => {
		if (timer === undefined) return;
		clearTimeout(timer);
		timer = undefined;
		const args = pending;
		pending = undefined;
		if (args) fn(...args);
	};

	wrapped.cancel = () => {
		clearTimeout(timer);
		timer = undefined;
		pending = undefined;
	};

	return wrapped;
}
