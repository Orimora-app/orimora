import type { RequestHandler } from '@sveltejs/kit';
import { ok, fail, parseBody } from '$lib/server/api-helpers';
import { generatePasskeyAuthenticationOptions } from '$lib/server/services/webauthn';
import {
	setChallenge,
	WebAuthnStoreUnavailable,
} from '$lib/server/services/webauthn-challenge-store';
import { checkRateLimit } from '$lib/server/rate-limit';
import { logger } from '$lib/server/logger';
import { pseudonymiseIpForLogs } from '$lib/server/auth/log-pii';
import { z } from 'zod';

const schema = z.object({
	email: z.string().email().optional(),
});

export const POST: RequestHandler = async (event) => {
	const ipRaw = event.getClientAddress();
	const ip = pseudonymiseIpForLogs(ipRaw); // A3-L-18: hashed for the logger
	const { allowed } = await checkRateLimit(`passkey:auth-options:${ipRaw}`, {
		max: 10,
		window: 60,
		// Enumeration defense — see F-03-012 + sibling passkey route.
		failClosed: true,
	});
	if (!allowed) return fail('Too many requests', 429);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);

	if (!parsed.success) {
		return fail('Invalid input');
	}

	try {
		const options = await generatePasskeyAuthenticationOptions(
			event.locals.db,
			parsed.data.email
		);
		const challengeKey = `auth:${options.challenge}`;
		await setChallenge(challengeKey, options.challenge);
		return ok({ options });
	} catch (err) {
		if (err instanceof WebAuthnStoreUnavailable) {
			logger.error('Passkey auth-options aborted: challenge store down', { ip });
			return fail('Authentication temporarily unavailable. Please try again shortly.', 503);
		}
		return fail(err instanceof Error ? err.message : 'Failed to generate options', 500);
	}
};
