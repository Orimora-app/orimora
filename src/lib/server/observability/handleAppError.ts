import { error } from '@sveltejs/kit';
import { getErrorTracker } from './error-tracker';
import { AppError, InfrastructureError } from '../errors';

/**
 * Single error boundary for route handlers (audit M-2). Maps a classified
 * {@link AppError} to an HTTP status and, for infrastructure failures, escalates
 * to the error tracker at `fatal` level — closing the alerting blindness from
 * H-1 where local `catch` blocks swallowed DB/Redis outages.
 *
 * Mapping:
 * - infrastructure → tracker `fatal` + 503 (never silently swallowed)
 * - authz          → 403
 * - validation     → 422 (message surfaced)
 * - domain         → 400 (message surfaced)
 *
 * Anything that is NOT an `AppError` is RETHROWN so SvelteKit's `handleError`
 * (`hooks.server.ts`) captures and scrubs it as a genuine 5xx. `AccessDeniedError`
 * is intentionally NOT handled here yet — routes map it via `mapAccessDeniedError`
 * until it is rehomed under `AuthzError` (Phase 4).
 *
 * Returns `never`: it always throws (a SvelteKit `HttpError` or the original).
 */
export function handleAppError(err: unknown, ctx: { transaction: string }): never {
	if (err instanceof InfrastructureError) {
		getErrorTracker().captureException(err, {
			level: 'fatal',
			transaction: ctx.transaction,
			tags: { subsystem: err.subsystem },
		});
		error(503, 'Service temporarily unavailable');
	}
	if (err instanceof AppError) {
		if (err.kind === 'infrastructure') {
			// Defensive: an infrastructure-kind error that is not InfrastructureError
			// still escalates (without a subsystem tag) rather than leaking as 5xx.
			getErrorTracker().captureException(err, {
				level: 'fatal',
				transaction: ctx.transaction,
			});
			error(503, 'Service temporarily unavailable');
		}
		if (err.kind === 'authz') error(403, 'Forbidden');
		if (err.kind === 'validation') error(422, err.message);
		if (err.kind === 'domain') error(400, err.message);
	}
	// Unknown / unclassified → let SvelteKit's handleError track + scrub it.
	throw err;
}
