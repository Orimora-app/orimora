import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail, logAuditFromEvent } from '#lib/server/api-helpers.ts';
import { MFA_CODE_MAX_LENGTH, verifyForLogin } from '#lib/server/services/mfa.ts';
import { recordBackupCodeUse } from '#lib/server/services/mfa-recovery.ts';
import { verifyPasskeyAuthentication } from '#lib/server/services/webauthn.ts';
import {
	consumeChallenge,
	WebAuthnStoreUnavailable,
} from '#lib/server/services/webauthn-challenge-store.ts';
import {
	STEP_UP_COOKIE,
	signStepUp,
	stepUpCookieOptions,
	type StepUpFactor,
} from '#lib/server/auth/step-up.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { recordAuthAttempt } from '#lib/server/observability/metrics.ts';
import { logger } from '#lib/server/logger.ts';

const codeSchema = z.object({ code: z.string().min(1).max(MFA_CODE_MAX_LENGTH) });
const passkeySchema = z.object({
	passkey: z.record(z.string(), z.unknown()),
	challenge: z.string(),
});
const schema = z.union([codeSchema, passkeySchema]);

/**
 * Step-up re-verification (E2.6). Confirms a current factor and stamps a
 * short-lived step-up cookie bound to the current session, unlocking gated
 * sensitive actions. Two factors are accepted:
 *   - `{ code }`            → a current TOTP or backup code (MFA users).
 *   - `{ passkey, challenge }` → a WebAuthn assertion (passkey users).
 * The passkey path verifies WITHOUT rotating the session (no `createLoginSession`)
 * and only accepts an assertion belonging to the signed-in user. Rate-limited
 * (fail-closed); audited.
 */
export const POST: RequestHandler = async (event) => {
	const { user, session } = requireAuth(event);
	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Invalid input');

	const { allowed } = await checkRateLimit(`stepup:verify:${user.id}`, {
		max: 5,
		window: 60,
		failClosed: true,
	});
	if (!allowed) return fail('Too many attempts. Please wait a moment and try again.', 429);

	if ('passkey' in parsed.data) {
		const { passkey, challenge } = parsed.data as z.infer<typeof passkeySchema>;
		let expectedChallenge: string | null;
		try {
			expectedChallenge = await consumeChallenge(`stepup:${challenge}`);
		} catch (err) {
			if (err instanceof WebAuthnStoreUnavailable) {
				logger.error('Step-up passkey verify aborted: challenge store down', {
					userId: user.id,
				});
				return fail(
					'Re-verification temporarily unavailable. Please try again shortly.',
					503
				);
			}
			throw err;
		}
		if (!expectedChallenge) return fail('Challenge expired. Please try again.', 400);

		let verifiedUserId: string;
		try {
			({ userId: verifiedUserId } = await verifyPasskeyAuthentication(
				event.locals.db,
				expectedChallenge,
				passkey
			));
		} catch {
			return await reject(event, user.id);
		}
		// The assertion must belong to the signed-in user — a valid passkey from
		// another account must NOT satisfy this user's step-up.
		if (verifiedUserId !== user.id) return await reject(event, user.id);

		return await grant(event, session.id, user.id, 'passkey', 'passkey');
	}

	const method = await verifyForLogin(
		event.locals.db,
		user.id,
		(parsed.data as { code: string }).code
	);
	if (!method) return await reject(event, user.id);
	if (method === 'backup') {
		await recordBackupCodeUse(event.locals.db, {
			userId: user.id,
			context: 'step_up',
			ipAddress: event.getClientAddress(),
		});
	}
	// A backup code is still a "totp"-family factor for cookie purposes.
	return await grant(event, session.id, user.id, 'totp', method);
};

async function grant(
	event: Parameters<RequestHandler>[0],
	sessionId: string,
	userId: string,
	cookieFactor: StepUpFactor,
	auditFactor: string
) {
	recordAuthAttempt('stepup', 'success');
	event.cookies.set(STEP_UP_COOKIE, signStepUp(sessionId, cookieFactor), stepUpCookieOptions());
	await logAuditFromEvent(event, {
		action: 'auth.step_up',
		resourceType: 'user',
		resourceId: userId,
		metadata: { factor: auditFactor },
	});
	return ok({ steppedUp: true });
}

async function reject(event: Parameters<RequestHandler>[0], userId: string) {
	recordAuthAttempt('stepup', 'failure');
	await logAuditFromEvent(event, {
		action: 'auth.step_up_failed',
		resourceType: 'user',
		resourceId: userId,
		outcome: 'failure',
		severity: 'warning',
	});
	return fail('Invalid code', 400);
}
