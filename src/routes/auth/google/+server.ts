import { redirect, type RequestHandler } from '@sveltejs/kit';
import { Google, generateCodeVerifier, generateState } from 'arctic';
import { config, isGoogleOAuthConfigured } from '#lib/server/config.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import {
	appBaseUrl,
	GOOGLE_OAUTH_STATE_COOKIE,
	GOOGLE_OAUTH_VERIFIER_COOKIE,
	GOOGLE_OAUTH_NONCE_COOKIE,
	isSafeOAuthRedirectPath,
	OAUTH_NEXT_COOKIE,
	oauthPkceCookieOptions,
} from '#lib/server/auth/oauth-helpers.ts';

export const GET: RequestHandler = async ({ url, cookies, getClientAddress }) => {
	if (!isGoogleOAuthConfigured()) {
		return new Response('Google sign-in is not configured.', { status: 503 });
	}

	const { allowed } = await checkRateLimit(`oauth:google:${getClientAddress()}`, {
		max: 30,
		window: 60,
		// Auth init — fail-closed on Redis-down (F-03-012). Without throttle,
		// an attacker can fan out OAuth state-token generation at line speed.
		failClosed: true,
	});
	if (!allowed) {
		return new Response('Too many requests. Please try again shortly.', { status: 429 });
	}

	const base = appBaseUrl();
	const google = new Google(
		config.googleClientId,
		config.googleClientSecret,
		`${base}/auth/google/callback`
	);

	const state = generateState();
	const codeVerifier = generateCodeVerifier();
	const authUrl = google.createAuthorizationURL(state, codeVerifier, [
		'openid',
		'email',
		'profile',
	]);

	// Binds the ID token to this browser's request; checked in the callback.
	const nonce = generateState();
	authUrl.searchParams.set('nonce', nonce);

	const pkce = oauthPkceCookieOptions();
	cookies.set(GOOGLE_OAUTH_STATE_COOKIE, state, pkce);
	cookies.set(GOOGLE_OAUTH_VERIFIER_COOKIE, codeVerifier, pkce);
	cookies.set(GOOGLE_OAUTH_NONCE_COOKIE, nonce, pkce);

	const rawNext = url.searchParams.get('next');
	if (rawNext && isSafeOAuthRedirectPath(rawNext)) {
		cookies.set(OAUTH_NEXT_COOKIE, rawNext, pkce);
	}

	// The one external destination of this route: Google's authorization endpoint.
	throw redirect(302, authUrl.toString(), { external: [authUrl.origin] });
};
