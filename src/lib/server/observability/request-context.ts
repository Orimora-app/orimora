import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context (E4.3) carried via AsyncLocalStorage so every log line,
 * audit event and error within a request shares one **correlation ID** without
 * threading it through every function call. Populated by `correlationIdHandle`
 * in `hooks.server.ts`; empty outside an HTTP request (e.g. worker jobs).
 */
export interface RequestContext {
	correlationId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` with the given request context bound for its async lifetime. */
export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
	return storage.run(ctx, fn);
}

/** The current request's correlation ID, or undefined outside a request. */
export function getCorrelationId(): string | undefined {
	return storage.getStore()?.correlationId;
}
