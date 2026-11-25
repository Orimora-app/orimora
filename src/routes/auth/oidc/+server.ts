import { redirect, type RequestHandler } from '@sveltejs/kit';
import { CodeChallengeMethod, OAuth2Client, generateCodeVerifier, generateState } from 'arctic';
import { config, isOidcOAuthConfigured } from '#lib/server/config.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { getOidcDiscovery } from '#lib/server/auth/oidc-discovery.ts';
import { resolveOidcLoginProvider } from '#lib/server/services/identity-providers.ts';
import {
	appBaseUrl,
	isSafeOAuthRedirectPath,
	OIDC_OAUTH_STATE_COOKIE,
	OIDC_OAUTH_VERIFIER_COOKIE,
	OIDC_OAUTH_NONCE_COOKIE,
	OIDC_OAUTH_TEAM_COOKIE,
	OAUTH_NEXT_COOKIE,
	oauthPkceCookieOptions,
} from '#lib/server/auth/oauth-helpers.ts';

export const GET: RequestHandler = async ({ url, cookies, getClientAddress, locals }) => {
	const { allowed } = await checkRateLimit(`oauth:oidc:${getClientAddress()}`, {
		max: 30,
		window: 60,
		// Auth init — fail-closed on Redis-down (F-03-012). See sibling Google route.
		failClosed: true,
	});
	if (!allowed) {
		return new Response('Too many requests. Please try again shortly.', { status: 429 });
	}

	// Per-Team-OIDC: route to a team's own provider when the request carries a
	// team slug (?team=) or an email hint (?login_hint=) that maps to one. Domain
	// match is primary, slug is the fallback. Falls back to the env provider.
	const teamSlug = url.searchParams.get('team');
	const loginHint = url.searchParams.get('login_hint');
	const teamProvider = await resolveOidcLoginProvider(locals.db, {
		email: loginHint,
		teamSlug,
	});

	if (!teamProvider && !isOidcOAuthConfigured()) {
		return new Response('OIDC sign-in is not configured.', { status: 503 });
	}

	const issuer = teamProvider ? teamProvider.config.issuer : config.oidcIssuer;
	const clientId = teamProvider ? teamProvider.config.clientId : config.oidcClientId;
	const clientSecret = teamProvider ? teamProvider.config.clientSecret : config.oidcClientSecret;
	const scopeStr = teamProvider
		? (teamProvider.config.scope ?? config.oidcScope)
		: config.oidcScope;

	let discovery;
	try {
		discovery = await getOidcDiscovery(issuer);
	} catch {
		return new Response('OIDC discovery failed.', { status: 503 });
	}

	const base = appBaseUrl();
	const client = new OAuth2Client(clientId, clientSecret, `${base}/auth/oidc/callback`);

	const state = generateState();
	const codeVerifier = generateCodeVerifier();
	const scopes = scopeStr.trim().split(/\s+/).filter(Boolean);
	const authUrl = client.createAuthorizationURLWithPKCE(
		discovery.authorization_endpoint,
		state,
		CodeChallengeMethod.S256,
		codeVerifier,
		scopes.length > 0 ? scopes : ['openid', 'email', 'profile']
	);

	// Binds the ID token to this browser's request; checked in the callback.
	const nonce = generateState();
	authUrl.searchParams.set('nonce', nonce);

	const pkce = oauthPkceCookieOptions();
	cookies.set(OIDC_OAUTH_STATE_COOKIE, state, pkce);
	cookies.set(OIDC_OAUTH_VERIFIER_COOKIE, codeVerifier, pkce);
	cookies.set(OIDC_OAUTH_NONCE_COOKIE, nonce, pkce);
	// Bridge the chosen per-team provider to the callback; clear any stale value
	// on the env path so a previous team selection can't leak in.
	if (teamProvider) {
		cookies.set(OIDC_OAUTH_TEAM_COOKIE, teamProvider.providerId, pkce);
	} else {
		cookies.delete(OIDC_OAUTH_TEAM_COOKIE, { path: '/' });
	}

	const rawNext = url.searchParams.get('next');
	if (rawNext && isSafeOAuthRedirectPath(rawNext)) {
		cookies.set(OAUTH_NEXT_COOKIE, rawNext, pkce);
	}

	// External by nature: the provider's authorization endpoint from discovery.
	throw redirect(302, authUrl.toString(), {
		external: [new URL(discovery.authorization_endpoint).origin],
	});
};
