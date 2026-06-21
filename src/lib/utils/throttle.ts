/**
 * Throttle — rate-limits `fn` to at most once per `ms` (leading + trailing edge).
 *
 * Unlike `debounce` (which waits for a quiet gap), throttle keeps firing during a
 * continuous burst — the right tool for live progress like a streaming preview,
 * where you want regular updates but not one per chunk.
 *
 * The returned function also exposes:
 *  - `flush()`  — run a pending trailing call immediately.
 *  - `cancel()` — drop a pending trailing call and reset the window.
 *
 * Pure timing util, no DOM — unit-tested with fake timers.
 */
export type Throttled<T extends (...args: never[]) => unknown> = T & {
	flush(): void;
	cancel(): void;
};

export function throttle<T extends (...args: never[]) => unknown>(fn: T, ms: number): Throttled<T> {
	let lastRun = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: Parameters<T> | undefined;

	const run = (args: Parameters<T>) => {
		lastRun = Date.now();
		pending = undefined;
		fn(...args);
	};

	const wrapped = ((...args: Parameters<T>) => {
		pending = args;
		const elapsed = Date.now() - lastRun;
		if (elapsed >= ms) {
			clearTimeout(timer);
			timer = undefined;
			run(args);
		} else if (timer === undefined) {
			timer = setTimeout(() => {
				timer = undefined;
				if (pending) run(pending);
			}, ms - elapsed);
		}
	}) as Throttled<T>;

	wrapped.flush = () => {
		clearTimeout(timer);
		timer = undefined;
		if (pending) run(pending);
	};

	wrapped.cancel = () => {
		clearTimeout(timer);
		timer = undefined;
		pending = undefined;
	};

	return wrapped;
}
