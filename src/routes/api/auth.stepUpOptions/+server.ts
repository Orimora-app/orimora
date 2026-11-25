import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, fail } from '#lib/server/api-helpers.ts';
import { generatePasskeyAuthenticationOptions } from '#lib/server/services/webauthn.ts';
import {
	setChallenge,
	WebAuthnStoreUnavailable,
} from '#lib/server/services/webauthn-challenge-store.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';

/**
 * Step-up via passkey (E2.6) — issue a WebAuthn assertion challenge scoped to
 * the *current* user's credentials. The matching verify happens in
 * `/api/auth.stepUp` ({ passkey, challenge }); unlike login it never rotates the
 * session, it only stamps the step-up cookie. Challenge keyed `stepup:` so it
 * can't be cross-used with the login (`auth:`) challenge namespace.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const { allowed } = await checkRateLimit(`stepup:options:${user.id}`, {
		max: 10,
		window: 60,
		failClosed: true,
	});
	if (!allowed) return fail('Too many requests', 429);

	try {
		// Scope to this user's credentials (allowCredentials) so the browser
		// only offers the signed-in user's passkeys.
		const options = await generatePasskeyAuthenticationOptions(event.locals.db, user.email);
		await setChallenge(`stepup:${options.challenge}`, options.challenge);
		return ok({ options });
	} catch (err) {
		if (err instanceof WebAuthnStoreUnavailable) {
			// H-1: the Redis challenge store is down — escalate so the outage is
			// visible, not just logged behind a generic 503.
			logger.error('Step-up passkey options aborted: challenge store down', {
				userId: user.id,
			});
			getErrorTracker().captureException(err, {
				level: 'error',
				transaction: 'auth.stepUpOptions',
				tags: { subsystem: 'redis' },
			});
			return fail('Re-verification temporarily unavailable. Please try again shortly.', 503);
		}
		// H-1 + don't leak raw error text to the client: escalate and answer generically.
		logger.error('Step-up passkey options failed', { userId: user.id, error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.stepUpOptions',
		});
		return fail('Failed to generate options', 500);
	}
};
