import type { Cookies } from '@sveltejs/kit';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { isProd } from '#lib/server/config.ts';
import { isMfaEnabled } from '#lib/server/services/mfa.ts';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '#lib/i18n-config.ts';
import {
	MFA_PENDING_COOKIE,
	mfaPendingCookieOptions,
	signMfaPending,
	type PendingAuthMethod,
} from './mfa-pending';
import {
	createLoginSession,
	SESSION_COOKIE,
	SESSION_COOKIE_MAX_AGE_SEC,
	type AuthMethod,
} from './session';

/** `session`: signed in. `mfa_pending`: the caller must send the user to {@link mfaChallengePath}. */
export type LoginOutcome = 'session' | 'mfa_pending';

const TOTP_PATH = '/verify/totp';

/**
 * A first factor that proves a second one by itself: an identity provider that
 * asserted MFA (`sso`), or a passkey. Everything else is a single factor.
 */
function isSingleFactor(authMethod: AuthMethod): authMethod is PendingAuthMethod {
	return authMethod !== 'sso' && authMethod !== 'passkey';
}

/**
 * The last step of every sign-in that is not the magic link itself: the first
 * factor is proven, now either the session starts or the TOTP step does.
 *
 * A user who enrolled TOTP gets no session from a single factor. Without this,
 * social sign-in and an accepted invitation were a way around the second factor
 * for anyone who controls the mailbox or the social account.
 */
export async function completeLogin(
	db: DbOrTx,
	cookies: Cookies,
	user: { id: string; locale: string | null },
	authMethod: AuthMethod
): Promise<LoginOutcome> {
	if (user.locale) cookies.set(LOCALE_COOKIE_NAME, user.locale, LOCALE_COOKIE_OPTIONS);

	if (isSingleFactor(authMethod) && (await isMfaEnabled(db, user.id))) {
		cookies.set(
			MFA_PENDING_COOKIE,
			signMfaPending(user.id, authMethod),
			mfaPendingCookieOptions()
		);
		return 'mfa_pending';
	}

	const sessionId = await createLoginSession(db, user.id, authMethod);
	cookies.set(SESSION_COOKIE, sessionId, {
		path: '/',
		httpOnly: true,
		secure: isProd,
		sameSite: 'lax',
		maxAge: SESSION_COOKIE_MAX_AGE_SEC,
	});
	return 'session';
}

/** Where to send the user for the TOTP step; `next` must already be validated. */
export function mfaChallengePath(next: string | null): string {
	return next ? `${TOTP_PATH}?next=${encodeURIComponent(next)}` : TOTP_PATH;
}
