import { Google, OAuth2RequestError, decodeIdToken } from 'arctic';
import { redirect, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { config, isGoogleOAuthConfigured } from '$lib/server/config';
import { findOrCreateUser } from '$lib/server/auth/magic-link';
import {
	RegistrationDisabledError,
	registrationErrorCode,
} from '$lib/server/auth/account-creation';
import {
	createLoginSession,
	SESSION_COOKIE,
	SESSION_COOKIE_MAX_AGE_SEC,
} from '$lib/server/auth/session';
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '$lib/i18n-config';
import {
	appBaseUrl,
	GOOGLE_OAUTH_STATE_COOKIE,
	GOOGLE_OAUTH_VERIFIER_COOKIE,
	isSafeOAuthRedirectPath,
	OAUTH_NEXT_COOKIE,
	oauthPkceCookieOptions,
} from '$lib/server/auth/oauth-helpers';

const GOOGLE_USERINFO = 'https://www.googleapis.com/oauth2/v3/userinfo';

async function resolveGoogleEmailAndName(
	accessToken: string,
	idTokenJwt: string | null
): Promise<{ email: string; name?: string } | null> {
	if (idTokenJwt) {
		try {
			const claims = decodeIdToken(idTokenJwt) as Record<string, unknown>;
			// L-1: assert audience (and Google's well-known issuer) before trusting
			// the ID-token claims; fall back to userinfo on any mismatch.
			const aud = claims.aud;
			const audOk =
				typeof aud === 'string'
					? aud === config.googleClientId
					: Array.isArray(aud) && aud.includes(config.googleClientId);
			const iss = typeof claims.iss === 'string' ? claims.iss : '';
			const issOk = iss === 'accounts.google.com' || iss === 'https://accounts.google.com';
			if (audOk && issOk) {
				const email = typeof claims.email === 'string' ? claims.email : undefined;
				const name = typeof claims.name === 'string' ? claims.name : undefined;
				if (email) {
					const parsed = z.string().email().safeParse(email);
					if (parsed.success) return { email: parsed.data, name };
				}
			} else {
				logger.warn(
					'Google ID token rejected: iss/aud mismatch — falling back to userinfo'
				);
			}
		} catch {
			// fall through to userinfo
		}
	}

	const res = await fetch(GOOGLE_USERINFO, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});
	if (!res.ok) return null;
	const body: unknown = await res.json();
	if (typeof body !== 'object' || body === null) return null;
	const rec = body as Record<string, unknown>;
	const email = typeof rec.email === 'string' ? rec.email : undefined;
	const name = typeof rec.name === 'string' ? rec.name : undefined;
	if (!email) return null;
	const parsed = z.string().email().safeParse(email);
	if (!parsed.success) return null;
	return { email: parsed.data, name };
}

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	if (!isGoogleOAuthConfigured()) {
		return new Response('Google sign-in is not configured.', { status: 503 });
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get(GOOGLE_OAUTH_STATE_COOKIE);
	const codeVerifier = cookies.get(GOOGLE_OAUTH_VERIFIER_COOKIE);

	const pkceOpts = oauthPkceCookieOptions();
	cookies.delete(GOOGLE_OAUTH_STATE_COOKIE, { path: '/' });
	cookies.delete(GOOGLE_OAUTH_VERIFIER_COOKIE, { path: '/' });

	if (!code || !state || !storedState || !codeVerifier || state !== storedState) {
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

	let accessToken: string;
	let idTokenJwt: string | null = null;
	try {
		const tokens = await google.validateAuthorizationCode(code, codeVerifier);
		accessToken = tokens.accessToken();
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

	const profile = await resolveGoogleEmailAndName(accessToken, idTokenJwt);
	if (!profile) {
		logger.warn('Google OAuth: could not resolve email');
		throw redirect(303, '/login?error=oauth_email');
	}

	try {
		const user = await findOrCreateUser(locals.db, profile.email, {
			displayName: profile.name,
		});
		// A3-M-3: global social login is NOT MFA-exempt (no guaranteed IdP MFA).
		const sessionId = await createLoginSession(locals.db, user.id, 'oauth_social');
		cookies.set(SESSION_COOKIE, sessionId, {
			path: '/',
			httpOnly: true,
			secure: pkceOpts.secure,
			sameSite: 'lax',
			maxAge: SESSION_COOKIE_MAX_AGE_SEC,
		});
		if (user.locale) {
			cookies.set(LOCALE_COOKIE_NAME, user.locale, LOCALE_COOKIE_OPTIONS);
		}
		logger.info('User signed in via Google OAuth', { userId: user.id });
	} catch (err) {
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
	const next = nextRaw && isSafeOAuthRedirectPath(nextRaw) ? nextRaw : '/home';
	throw redirect(303, next);
};
