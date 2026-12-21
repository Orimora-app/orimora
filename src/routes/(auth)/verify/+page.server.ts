import { redirect, error } from '@sveltejs/kit';
import {
	verifyMagicLink,
	findOrCreateUser,
	FirstAccountRestrictedError,
	RegistrationDisabledError,
} from '#lib/server/auth/magic-link.ts';
import { pseudonymiseEmailForLogs } from '#lib/server/auth/log-pii.ts';
import { isSafeOAuthRedirectPath } from '#lib/server/auth/oauth-helpers.ts';
import { createLoginSession, SESSION_COOKIE } from '#lib/server/auth/session.ts';
import { recordOperatorLinkUse } from '#lib/server/services/auth/operatorLoginLink.ts';
import { isMfaEnabled } from '#lib/server/services/mfa.ts';
import {
	MFA_PENDING_COOKIE,
	signMfaPending,
	mfaPendingCookieOptions,
} from '#lib/server/auth/mfa-pending.ts';
import { isProd } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '#lib/i18n-config.ts';
import type { PageServerLoad } from './$types';
import { APP_START_PATH } from '#lib/utils/start-preferences.ts';

const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

export const load: PageServerLoad = async ({ url, locals, cookies, getClientAddress }) => {
	const token = url.searchParams.get('token');

	if (!token) {
		error(400, 'Missing token', { code: 'MISSING_TOKEN' });
	}

	// Closes F-01-013 (P1) — Defense-in-Depth IP rate-limit on /verify:
	//   Even with the F-01-009 atomic-claim fix in `verifyMagicLink`, the
	//   /verify endpoint is a brute-force surface (random tokens) that
	//   should not allow unbounded DB lookups from a single IP. We mirror
	//   the cap used on /login (5/min/IP) — per-IP because the token
	//   itself rotates every attempt and is not predictable enough to key
	//   on. Failures are NOT logged here individually (would create log
	//   noise from the corporate link-preview bots that pre-fetch every
	//   sign-in link); the throttle event itself is the audit signal.
	const clientIp = getClientAddress();
	const { allowed: rateAllowed } = await checkRateLimit(`verify:ip:${clientIp}`, {
		max: 10,
		window: 60,
		// Auth path — fail-closed on Redis-down (F-03-012). A fail-open here
		// reopens the magic-link brute-force window F-01-013 was meant to close.
		failClosed: true,
	});
	if (!rateAllowed) {
		logger.warn('Magic-link verify rate-limit exceeded', { clientIp });
		error(429, 'Too many verification attempts. Please wait a moment and try again.', {
			code: 'RATE_LIMITED',
		});
	}

	const result = await verifyMagicLink(locals.db, token);

	if (!result) {
		error(400, 'This sign-in link is invalid or has already been used.', {
			code: 'INVALID_TOKEN',
		});
	}

	// `redirect`/`error` throw and must NOT be swallowed by the catch below, so
	// the decision (full session vs MFA-pending) is recorded in a flag and acted
	// on after the try block (mirrors the existing `/home` redirect).
	let mfaRequired = false;
	try {
		// Only a link from scripts/login-link.mjs counts as operator-issued; the
		// first-account rule in findOrCreateUser depends on it.
		const user = await findOrCreateUser(locals.db, result.email, {
			operatorIssued: result.issuedByOperator,
		});

		// A link issued from the server shell instead of by mail leaves a trace:
		// audit entry plus a notice for the user (see operatorLoginLink.ts).
		if (result.issuedByOperator) {
			await recordOperatorLinkUse(locals.db, { userId: user.id, ipAddress: clientIp });
		}

		// E2.5: gate magic-link logins behind TOTP when the user has it enabled.
		// We do NOT create a session yet (preserves createLoginSession's session-
		// fixation guard) — set a short-lived signed pending cookie instead.
		if (await isMfaEnabled(locals.db, user.id)) {
			cookies.set(MFA_PENDING_COOKIE, signMfaPending(user.id), mfaPendingCookieOptions());
			if (user.locale) {
				cookies.set(LOCALE_COOKIE_NAME, user.locale, LOCALE_COOKIE_OPTIONS);
			}
			mfaRequired = true;
		} else {
			const sessionId = await createLoginSession(locals.db, user.id);
			cookies.set(SESSION_COOKIE, sessionId, {
				path: '/',
				httpOnly: true,
				secure: isProd,
				sameSite: 'lax',
				maxAge: SESSION_MAX_AGE,
			});
			if (user.locale) {
				cookies.set(LOCALE_COOKIE_NAME, user.locale, LOCALE_COOKIE_OPTIONS);
			}
			// M-7: never log the raw email — pseudonymise it (F-01-016) so the log
			// stream is not a PII store. `userId` already gives stable correlation.
			logger.info('User signed in via magic link', {
				userId: user.id,
				emailHash: pseudonymiseEmailForLogs(result.email),
				isNewUser: result.isNewUser,
			});
		}
	} catch (err) {
		if (err instanceof FirstAccountRestrictedError) {
			redirect(303, '/login?error=first_account_restricted');
		}
		if (err instanceof RegistrationDisabledError) {
			// Same landing as the SSO callbacks: the login page explains it in the
			// user's language instead of a bare "403 Forbidden".
			redirect(303, '/login?error=registration_disabled');
		}
		logger.error('Failed to create session after magic link verification', { error: err });
		error(500, 'Sign-in failed. Please try again.', { code: 'SESSION_ERROR' });
	}

	// Resume the deep link the user was headed to before signing in (e.g. the
	// OAuth consent screen). Re-validated here — the email URL is attacker-
	// visible input. MFA keeps carrying it through the TOTP step.
	const rawNext = url.searchParams.get('next');
	const next = rawNext && isSafeOAuthRedirectPath(rawNext) ? rawNext : null;
	if (mfaRequired) {
		redirect(303, next ? `/verify/totp?next=${encodeURIComponent(next)}` : '/verify/totp');
	}
	redirect(303, next ?? APP_START_PATH);
};
