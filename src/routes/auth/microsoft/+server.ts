import { redirect, type RequestHandler } from '@sveltejs/kit';
import { MicrosoftEntraId, generateCodeVerifier, generateState } from 'arctic';
import { config, isMicrosoftOAuthConfigured } from '$lib/server/config';
import { checkRateLimit } from '$lib/server/rate-limit';
import {
	appBaseUrl,
	MICROSOFT_OAUTH_STATE_COOKIE,
	MICROSOFT_OAUTH_VERIFIER_COOKIE,
	isSafeOAuthRedirectPath,
	OAUTH_NEXT_COOKIE,
	oauthPkceCookieOptions,
} from '$lib/server/auth/oauth-helpers';

export const GET: RequestHandler = async ({ url, cookies, getClientAddress }) => {
	if (!isMicrosoftOAuthConfigured()) {
		return new Response('Microsoft sign-in is not configured.', { status: 503 });
	}

	const { allowed } = await checkRateLimit(`oauth:microsoft:${getClientAddress()}`, {
		max: 30,
		window: 60,
		// Auth init — fail-closed on Redis-down (F-03-012). See sibling Google route.
		failClosed: true,
	});
	if (!allowed) {
		return new Response('Too many requests. Please try again shortly.', { status: 429 });
	}

	const base = appBaseUrl();
	const microsoft = new MicrosoftEntraId(
		config.microsoftTenantId,
		config.microsoftClientId,
		config.microsoftClientSecret,
		`${base}/auth/microsoft/callback`
	);

	const state = generateState();
	const codeVerifier = generateCodeVerifier();
	const authUrl = microsoft.createAuthorizationURL(state, codeVerifier, [
		'openid',
		'email',
		'profile',
	]);
	authUrl.searchParams.set('nonce', '_');

	const pkce = oauthPkceCookieOptions();
	cookies.set(MICROSOFT_OAUTH_STATE_COOKIE, state, pkce);
	cookies.set(MICROSOFT_OAUTH_VERIFIER_COOKIE, codeVerifier, pkce);

	const rawNext = url.searchParams.get('next');
	if (rawNext && isSafeOAuthRedirectPath(rawNext)) {
		cookies.set(OAUTH_NEXT_COOKIE, rawNext, pkce);
	}

	throw redirect(302, authUrl.toString());
};
