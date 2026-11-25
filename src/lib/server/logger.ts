/**
 * Server-side re-export of the isomorphic logger.
 *
 * The actual implementation lives in `#lib/logger.ts` so client-side code
 * (Svelte components, browser utilities) can use the same API without
 * pulling in `$env/dynamic/private`. This thin wrapper exists so existing
 * server imports (`from '../logger'`) keep working and so server-only
 * loggers can be added here later without touching client code.
 */
import { setAmbientContextProvider } from '#lib/logger.ts';
import { getCorrelationId } from '#lib/server/observability/request-context.ts';

// E4.3: auto-attach the per-request correlation ID to every server log line.
// Importing this server-only module wires AsyncLocalStorage into the isomorphic
// logger without pulling `node:async_hooks` into the client bundle.
setAmbientContextProvider(() => {
	const correlationId = getCorrelationId();
	return correlationId ? { correlationId } : undefined;
});

export { logger } from '#lib/logger.ts';
