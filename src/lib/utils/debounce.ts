/**
 * Debounce — returns a function that delays calling `fn` until `ms` have elapsed
 * since the last invocation (trailing edge). Each call resets the timer and the
 * latest arguments win. Pure timing util, no DOM — unit-tested with fake timers.
 */
export function debounce<T extends (...args: never[]) => unknown>(fn: T, ms: number): T {
	let timer: ReturnType<typeof setTimeout>;
	return ((...args: Parameters<T>) => {
		clearTimeout(timer);
		timer = setTimeout(() => fn(...args), ms);
	}) as T;
}
