/**
 * Isomorphic structured logger — runs in both server and client contexts.
 *
 * Closes F-07-010 (no `console.error` in production code). Client-side code
 * (Svelte components, browser utilities) cannot import `#lib/server/logger.ts`
 * because that pulls in `$env/dynamic/private` and breaks the bundle. This
 * module provides the same public API but uses `import.meta.env.DEV` (Vite
 * built-in, available everywhere) instead of the server-only `isDev` flag.
 *
 * `#lib/server/logger.ts` re-exports from here so we don't drift between
 * two near-identical implementations.
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';
type LogContext = Record<string, unknown>;

/**
 * Serialise an Error so its `message`, `name`, `stack`, and `cause` survive
 * `JSON.stringify`. Without this, Error instances log as `{}` because their
 * own properties are non-enumerable.
 */
function serialiseError(err: unknown): unknown {
	if (!(err instanceof Error)) return err;
	const out: Record<string, unknown> = {
		name: err.name,
		message: err.message,
	};
	if (err.stack) out.stack = err.stack;
	if (err.cause !== undefined) out.cause = serialiseError(err.cause);
	for (const key of Object.keys(err)) {
		if (key in out) continue;
		out[key] = (err as unknown as Record<string, unknown>)[key];
	}
	return out;
}

function normaliseContext(context?: LogContext): LogContext | undefined {
	if (!context) return context;
	const out: LogContext = {};
	for (const [key, value] of Object.entries(context)) {
		out[key] = value instanceof Error ? serialiseError(value) : value;
	}
	return out;
}

// `import.meta.env` is a Vite built-in (set in both the browser and SSR bundles)
// but is `undefined` under plain Node/tsx — e.g. CLI scripts like
// `storage:migrate-s3` that import server services. Guard so the logger loads
// in every runtime; `false` (no debug output) is the right default off-Vite.
const IS_DEV = import.meta.env?.DEV ?? false;

/**
 * Ambient context provider (E4.3). The server wires this (in
 * `#lib/server/logger.ts`) to read the per-request correlation ID from
 * AsyncLocalStorage. Kept as an injected function so this isomorphic module
 * never imports `node:async_hooks` (which would break the client bundle).
 * Per-call context wins over ambient fields.
 */
let ambientContextProvider: (() => LogContext | undefined) | null = null;

export function setAmbientContextProvider(provider: (() => LogContext | undefined) | null): void {
	ambientContextProvider = provider;
}

function formatMessage(level: LogLevel, message: string, context?: LogContext): string {
	const ambient = ambientContextProvider?.();
	const safeContext = normaliseContext(context);
	const merged = ambient || safeContext ? { ...ambient, ...safeContext } : undefined;
	if (IS_DEV) {
		const ctx = merged ? ` ${JSON.stringify(merged)}` : '';
		return `[${level.toUpperCase()}] ${message}${ctx}`;
	}
	return JSON.stringify({
		level,
		message,
		...merged,
		timestamp: new Date().toISOString(),
	});
}

export const logger = {
	debug(message: string, context?: LogContext) {
		if (IS_DEV) console.debug(formatMessage('debug', message, context));
	},
	info(message: string, context?: LogContext) {
		console.info(formatMessage('info', message, context));
	},
	warn(message: string, context?: LogContext) {
		console.warn(formatMessage('warn', message, context));
	},
	error(message: string, context?: LogContext) {
		console.error(formatMessage('error', message, context));
	},
};
