import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, fail } from '$lib/server/api-helpers';
import { requireStepUp } from '$lib/server/auth/step-up';
import { generatePasskeyRegistrationOptions } from '$lib/server/services/webauthn';
import {
	setChallenge,
	WebAuthnStoreUnavailable,
} from '$lib/server/services/webauthn-challenge-store';
import { logger } from '$lib/server/logger';

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	// A3-M-6: enrolling a new factor is sensitive — a hijacked session must
	// re-verify before planting a persistent attacker-controlled passkey.
	await requireStepUp(event);

	try {
		const options = await generatePasskeyRegistrationOptions(
			event.locals.db,
			user.id,
			user.email
		);
		await setChallenge(`reg:${user.id}`, options.challenge);
		return ok({ options });
	} catch (err) {
		if (err instanceof WebAuthnStoreUnavailable) {
			logger.error('Passkey registration-options aborted: challenge store down', {
				userId: user.id,
			});
			return fail(
				'Passkey registration temporarily unavailable. Please try again shortly.',
				503
			);
		}
		return fail(err instanceof Error ? err.message : 'Failed to generate options', 500);
	}
};
