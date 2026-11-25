import type { RequestEvent } from '@sveltejs/kit';
import { applyPendingOperatorMfaReset } from '#lib/server/services/mfa-recovery.ts';
import type { SessionUser } from './session';

/**
 * Session-hook adapter: the account's second factor was removed with
 * `scripts/reset-mfa.mjs` (`ValidSession.operatorMfaResetPending`). Leaves the
 * trace through the service, with the address of the request that first
 * carried the account's session after the reset.
 */
export async function traceOperatorMfaReset(event: RequestEvent, user: SessionUser): Promise<void> {
	await applyPendingOperatorMfaReset(event.locals.db, user, event.getClientAddress());
}
