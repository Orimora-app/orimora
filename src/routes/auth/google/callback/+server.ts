import { Google, OAuth2RequestError } from 'arctic';
import { redirect, type RequestHandler } from '@sveltejs/kit';
import { config, isGoogleOAuthConfigured } from '#lib/server/config.ts';
import {
	emailTrust,
	ExternalLoginError,
	issuerKeys,
	resolveExternalLogin,
} from '#lib/server/services/auth/external-login.ts';
import {
	RegistrationDisabledError,
	registrationErrorCode,
} from '#lib/server/auth/account-creation.ts';
import {
	completeLogin,
	mfaChallengePath,
	type LoginOutcome,
} from '#lib/server/auth/complete-login.ts';
import {
	IdTokenError,
	identityFromClaims,
	verifyIdToken,
	type ExternalIdentity,
} from '#lib/server/auth/oidc-claims.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import {
	appBaseUrl,
	GOOGLE_OAUTH_STATE_COOKIE,
	GOOGLE_OAUTH_VERIFIER_COOKIE,
	GOOGLE_OAUTH_NONCE_COOKIE,
	isSafeOAuthRedirectPath,
	OAUTH_NEXT_COOKIE,
} from '#lib/server/auth/oauth-helpers.ts';
import { APP_START_PATH } from '#lib/utils/start-preferences.ts';

/** Both forms appear in Google's ID tokens. */
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	if (!isGoogleOAuthConfigured()) {
		return new Response('Google sign-in is not configured.', { status: 503 });
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get(GOOGLE_OAUTH_STATE_COOKIE);
	const codeVerifier = cookies.get(GOOGLE_OAUTH_VERIFIER_COOKIE);
	const nonce = cookies.get(GOOGLE_OAUTH_NONCE_COOKIE);

	cookies.delete(GOOGLE_OAUTH_STATE_COOKIE, { path: '/' });
	cookies.delete(GOOGLE_OAUTH_VERIFIER_COOKIE, { path: '/' });
	cookies.delete(GOOGLE_OAUTH_NONCE_COOKIE, { path: '/' });

	if (!code || !state || !storedState || !codeVerifier || !nonce || state !== storedState) {
		throw redirect(303, '/login?error=oauth_state');
	}

	if (url.searchParams.get('error')) {
		throw redirect(303, '/login?error=oauth_denied');
	}

	const base = appBaseUrl();
	const google = new Google(
		config.googleClientId,
		config.googleClientSecret,
		`${base}/auth/google/callback`
	);

	let idTokenJwt: string | null = null;
	try {
		const tokens = await google.validateAuthorizationCode(code, codeVerifier);
		try {
			idTokenJwt = tokens.idToken();
		} catch {
			idTokenJwt = null;
		}
	} catch (err) {
		if (err instanceof OAuth2RequestError) {
			logger.warn('Google OAuth token exchange failed', {
				description: err.description,
				code: err.code,
			});
		} else {
			logger.error('Google OAuth token exchange error', { error: err });
		}
		throw redirect(303, '/login?error=oauth_failed');
	}

	let identity: ExternalIdentity;
	try {
		identity = identityFromClaims(
			verifyIdToken(idTokenJwt, {
				issuers: GOOGLE_ISSUERS,
				clientId: config.googleClientId,
				nonce,
			})
		);
	} catch (err) {
		if (!(err instanceof IdTokenError)) throw err;
		logger.warn('Google sign-in refused: ID token rejected', { reason: err.reason });
		throw redirect(303, '/login?error=oauth_failed');
	}
	let outcome: LoginOutcome;
	try {
		const user = await resolveExternalLogin(locals.db, {
			issuerKey: issuerKeys.google(),
			identity,
			emailTrusted: emailTrust.google(identity),
			team: null,
		});
		// A3-M-3: global social login is NOT MFA-exempt (no guaranteed IdP MFA).
		outcome = await completeLogin(locals.db, cookies, user, 'oauth_social');
		logger.info('User signed in via Google OAuth', { userId: user.id });
	} catch (err) {
		if (err instanceof ExternalLoginError) {
			throw redirect(303, `/login?error=${err.code}`);
		}
		if (err instanceof RegistrationDisabledError) {
			throw redirect(303, `/login?error=${registrationErrorCode(err)}`);
		}
		// H-1: RegistrationDisabledError handled above; anything left is an
		// unexpected (most likely DB) failure — escalate so a sign-in outage is
		// visible instead of every user seeing a generic oauth_failed.
		logger.error('Google OAuth session creation failed', { error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.google.session',
		});
		throw redirect(303, '/login?error=oauth_failed');
	}

	const nextRaw = cookies.get(OAUTH_NEXT_COOKIE);
	cookies.delete(OAUTH_NEXT_COOKIE, { path: '/' });
	const next = nextRaw && isSafeOAuthRedirectPath(nextRaw) ? nextRaw : null;
	if (outcome === 'mfa_pending') throw redirect(303, mfaChallengePath(next));
	throw redirect(303, next ?? APP_START_PATH);
};
