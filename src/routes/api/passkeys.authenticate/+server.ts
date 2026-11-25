import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { ok, fail, parseBody } from '#lib/server/api-helpers.ts';
import { verifyPasskeyAuthentication } from '#lib/server/services/webauthn.ts';
import {
	consumeChallenge,
	WebAuthnStoreUnavailable,
} from '#lib/server/services/webauthn-challenge-store.ts';
import {
	createLoginSession,
	SESSION_COOKIE,
	SESSION_COOKIE_MAX_AGE_SEC,
} from '#lib/server/auth/session.ts';
import { isProd } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { pseudonymiseIpForLogs } from '#lib/server/auth/log-pii.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '#lib/i18n-config.ts';

const schema = z.object({
	response: z.record(z.string(), z.unknown()),
	challenge: z.string(),
});

export const POST: RequestHandler = async (event) => {
	const ipRaw = event.getClientAddress();
	const ip = pseudonymiseIpForLogs(ipRaw); // A3-L-18: hashed for the logger
	const { allowed } = await checkRateLimit(`passkey:authenticate:${ipRaw}`, {
		max: 5,
		window: 60,
		// Brute-force defense MUST stay active even with Redis down (F-03-012):
		// a fail-open here would let an attacker pound passkey verification
		// at line speed during any Redis blip.
		failClosed: true,
	});
	if (!allowed)
		return fail('Too many authentication attempts (or service throttle unavailable)', 429);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Invalid input');
	}

	let expectedChallenge: string | null;
	try {
		expectedChallenge = await consumeChallenge(`auth:${parsed.data.challenge}`);
	} catch (err) {
		if (err instanceof WebAuthnStoreUnavailable) {
			logger.error('Passkey authenticate aborted: challenge store down', { ip });
			return fail('Authentication temporarily unavailable. Please try again shortly.', 503);
		}
		throw err;
	}

	if (!expectedChallenge) {
		return fail('Authentication challenge expired. Please try again.', 400);
	}

	try {
		const { userId } = await verifyPasskeyAuthentication(
			event.locals.db,
			expectedChallenge,
			parsed.data.response
		);

		const sessionId = await createLoginSession(event.locals.db, userId, 'passkey');
		event.cookies.set(SESSION_COOKIE, sessionId, {
			path: '/',
			httpOnly: true,
			secure: isProd,
			sameSite: 'lax',
			maxAge: SESSION_COOKIE_MAX_AGE_SEC,
		});

		const [user] = await event.locals.db
			.select({ locale: users.locale })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);

		if (user?.locale) {
			event.cookies.set(LOCALE_COOKIE_NAME, user.locale, LOCALE_COOKIE_OPTIONS);
		}

		logger.info('User signed in via Passkey', { userId });
		return ok({ success: true });
	} catch (err) {
		logger.warn('Passkey authentication failed', {
			error: err instanceof Error ? err.message : err,
		});
		return fail('Authentication failed', 401);
	}
};
