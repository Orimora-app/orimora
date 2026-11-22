import { MicrosoftEntraId, OAuth2RequestError, decodeIdToken } from 'arctic';
import { redirect, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { config, isMicrosoftOAuthConfigured } from '$lib/server/config';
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
	MICROSOFT_OAUTH_STATE_COOKIE,
	MICROSOFT_OAUTH_VERIFIER_COOKIE,
	isSafeOAuthRedirectPath,
	OAUTH_NEXT_COOKIE,
	oauthPkceCookieOptions,
} from '$lib/server/auth/oauth-helpers';

const MS_GRAPH_ME = 'https://graph.microsoft.com/v1.0/me';

async function resolveMicrosoftProfile(
	accessToken: string,
	idTokenJwt: string | null
): Promise<{ email: string; name?: string } | null> {
	if (idTokenJwt) {
		try {
			const claims = decodeIdToken(idTokenJwt) as Record<string, unknown>;
			// L-1: assert audience before trusting the ID-token claims. The MS
			// issuer is tenant-specific (and the app may be multi-tenant), so we
			// gate on `aud` only and fall back to Graph on mismatch.
			const aud = claims.aud;
			const audOk =
				typeof aud === 'string'
					? aud === config.microsoftClientId
					: Array.isArray(aud) && aud.includes(config.microsoftClientId);
			if (audOk) {
				const email = typeof claims.email === 'string' ? claims.email : undefined;
				const name = typeof claims.name === 'string' ? claims.name : undefined;
				if (email) {
					const parsed = z.string().email().safeParse(email);
					if (parsed.success) return { email: parsed.data, name };
				}
			} else {
				logger.warn('Microsoft ID token rejected: aud mismatch — falling back to Graph');
			}
		} catch {
			// fall through to Graph API
		}
	}

	const res = await fetch(MS_GRAPH_ME, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});
	if (!res.ok) return null;
	const body: unknown = await res.json();
	if (typeof body !== 'object' || body === null) return null;
	const rec = body as Record<string, unknown>;
	const email =
		typeof rec.mail === 'string'
			? rec.mail
			: typeof rec.userPrincipalName === 'string'
				? rec.userPrincipalName
				: undefined;
	const name = typeof rec.displayName === 'string' ? rec.displayName : undefined;
	if (!email) return null;
	const parsed = z.string().email().safeParse(email);
	if (!parsed.success) return null;
	return { email: parsed.data, name };
}

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	if (!isMicrosoftOAuthConfigured()) {
		return new Response('Microsoft sign-in is not configured.', { status: 503 });
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get(MICROSOFT_OAUTH_STATE_COOKIE);
	const codeVerifier = cookies.get(MICROSOFT_OAUTH_VERIFIER_COOKIE);

	cookies.delete(MICROSOFT_OAUTH_STATE_COOKIE, { path: '/' });
	cookies.delete(MICROSOFT_OAUTH_VERIFIER_COOKIE, { path: '/' });

	if (!code || !state || !storedState || !codeVerifier || state !== storedState) {
		throw redirect(303, '/login?error=oauth_state');
	}

	if (url.searchParams.get('error')) {
		throw redirect(303, '/login?error=oauth_denied');
	}

	const base = appBaseUrl();
	const microsoft = new MicrosoftEntraId(
		config.microsoftTenantId,
		config.microsoftClientId,
		config.microsoftClientSecret,
		`${base}/auth/microsoft/callback`
	);

	let accessToken: string;
	let idTokenJwt: string | null = null;
	try {
		const tokens = await microsoft.validateAuthorizationCode(code, codeVerifier);
		accessToken = tokens.accessToken();
		try {
			idTokenJwt = tokens.idToken();
		} catch {
			idTokenJwt = null;
		}
	} catch (err) {
		if (err instanceof OAuth2RequestError) {
			logger.warn('Microsoft OAuth token exchange failed', {
				description: err.description,
				code: err.code,
			});
		} else {
			logger.error('Microsoft OAuth token exchange error', { error: err });
		}
		throw redirect(303, '/login?error=oauth_failed');
	}

	const profile = await resolveMicrosoftProfile(accessToken, idTokenJwt);
	if (!profile) {
		logger.warn('Microsoft OAuth: could not resolve email');
		throw redirect(303, '/login?error=oauth_email');
	}

	const pkceOpts = oauthPkceCookieOptions();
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
		logger.info('User signed in via Microsoft OAuth', { userId: user.id });
	} catch (err) {
		if (err instanceof RegistrationDisabledError) {
			throw redirect(303, `/login?error=${registrationErrorCode(err)}`);
		}
		// H-1: RegistrationDisabledError handled above; anything left is an
		// unexpected (most likely DB) failure — escalate so a sign-in outage is
		// visible instead of every user seeing a generic oauth_failed.
		logger.error('Microsoft OAuth session creation failed', { error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.microsoft.session',
		});
		throw redirect(303, '/login?error=oauth_failed');
	}

	const nextRaw = cookies.get(OAUTH_NEXT_COOKIE);
	cookies.delete(OAUTH_NEXT_COOKIE, { path: '/' });
	const next = nextRaw && isSafeOAuthRedirectPath(nextRaw) ? nextRaw : '/home';
	throw redirect(303, next);
};
