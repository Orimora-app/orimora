import { OAuth2Client, OAuth2RequestError, decodeIdToken } from 'arctic';
import { redirect, isRedirect, type RequestHandler } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { config, isOidcOAuthConfigured } from '$lib/server/config';
import { findOrCreateUser, RegistrationDisabledError } from '$lib/server/auth/magic-link';
import {
	createLoginSession,
	SESSION_COOKIE,
	SESSION_COOKIE_MAX_AGE_SEC,
} from '$lib/server/auth/session';
import { getOidcDiscovery } from '$lib/server/auth/oidc-discovery';
import { oidcClaimsIndicateMfa } from '$lib/server/auth/mfa-signal';
import {
	getEnabledProviderById,
	emailDomainAllowed,
} from '$lib/server/services/identity-providers';
import { users } from '$lib/server/db/schema';
import { safeOutboundFetch } from '$lib/server/utils/safe-outbound-fetch';
import { assertSafeOutboundUrl, SsrfError } from '$lib/server/utils/ssrf';
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '$lib/i18n-config';
import {
	appBaseUrl,
	isSafeOAuthRedirectPath,
	OIDC_OAUTH_STATE_COOKIE,
	OIDC_OAUTH_VERIFIER_COOKIE,
	OIDC_OAUTH_TEAM_COOKIE,
	OAUTH_NEXT_COOKIE,
	oauthPkceCookieOptions,
} from '$lib/server/auth/oauth-helpers';

function parseEmailFromClaims(claims: Record<string, unknown>): string | null {
	const email = typeof claims.email === 'string' ? claims.email : undefined;
	if (email) {
		const parsed = z.string().email().safeParse(email);
		if (parsed.success) return parsed.data;
	}
	return null;
}

function parseNameFromClaims(claims: Record<string, unknown>): string | undefined {
	if (typeof claims.name === 'string' && claims.name.trim()) return claims.name.trim();
	if (typeof claims.preferred_username === 'string' && claims.preferred_username.trim()) {
		return claims.preferred_username.trim();
	}
	return undefined;
}

/**
 * L-1: validate the issuer + audience of a decoded ID token before trusting its
 * claims. The token is fetched directly from the (TLS) token endpoint so its
 * origin is already trusted, but asserting `iss`/`aud` guards against a
 * misconfiguration pointing at a multi-tenant issuer that mints tokens for other
 * audiences. On failure the caller falls back to the userinfo endpoint.
 */
function idTokenClaimsTrusted(
	claims: Record<string, unknown>,
	expectedIssuer: string,
	expectedClientId: string
): boolean {
	const iss = typeof claims.iss === 'string' ? claims.iss : null;
	// Normalize a single trailing slash so `https://issuer` and `https://issuer/`
	// are treated as equal (a common discovery-vs-token discrepancy).
	const norm = (s: string) => s.replace(/\/$/, '');
	if (!iss || norm(iss) !== norm(expectedIssuer)) return false;

	const aud = claims.aud;
	const audOk =
		typeof aud === 'string'
			? aud === expectedClientId
			: Array.isArray(aud) && aud.includes(expectedClientId);
	return audOk;
}

async function resolveOidcProfile(
	discovery: Awaited<ReturnType<typeof getOidcDiscovery>>,
	accessToken: string,
	idTokenJwt: string | null,
	expectedIssuer: string,
	expectedClientId: string
): Promise<{ email: string; name?: string } | null> {
	if (idTokenJwt) {
		try {
			const claims = decodeIdToken(idTokenJwt) as Record<string, unknown>;
			// L-1: only trust ID-token claims whose iss/aud match this client.
			if (idTokenClaimsTrusted(claims, expectedIssuer, expectedClientId)) {
				const email = parseEmailFromClaims(claims);
				if (email) return { email, name: parseNameFromClaims(claims) };
			} else {
				logger.warn('OIDC ID token rejected: iss/aud mismatch — falling back to userinfo');
			}
		} catch {
			// userinfo fallback
		}
	}

	if (!discovery.userinfo_endpoint) return null;
	// Defense-in-depth: the userinfo_endpoint is taken from the discovery JSON,
	// which itself was already SSRF-validated. But a compromised IdP (or a
	// malicious operator pointing at one) could put an internal URL there to
	// pivot through the access token. Re-validate via safeOutboundFetch.
	let res: Response;
	try {
		({ response: res } = await safeOutboundFetch(discovery.userinfo_endpoint, {
			redirect: 'error',
			init: {
				headers: { Authorization: `Bearer ${accessToken}` },
			},
		}));
	} catch (err) {
		if (err instanceof SsrfError) {
			logger.warn('OIDC userinfo_endpoint rejected by SSRF guard', {
				code: err.code,
			});
			return null;
		}
		throw err;
	}
	if (!res.ok) return null;
	const body: unknown = await res.json();
	if (typeof body !== 'object' || body === null) return null;
	const rec = body as Record<string, unknown>;
	const email = parseEmailFromClaims(rec);
	if (!email) return null;
	return { email, name: parseNameFromClaims(rec) };
}

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get(OIDC_OAUTH_STATE_COOKIE);
	const codeVerifier = cookies.get(OIDC_OAUTH_VERIFIER_COOKIE);
	const teamProviderId = cookies.get(OIDC_OAUTH_TEAM_COOKIE);

	cookies.delete(OIDC_OAUTH_STATE_COOKIE, { path: '/' });
	cookies.delete(OIDC_OAUTH_VERIFIER_COOKIE, { path: '/' });
	cookies.delete(OIDC_OAUTH_TEAM_COOKIE, { path: '/' });

	// Per-Team-OIDC: when init stashed a provider id, re-load its exact config.
	// A null result means the provider was disabled/deleted mid-flow → reject.
	const teamProvider = teamProviderId
		? await getEnabledProviderById(locals.db, teamProviderId, 'oidc')
		: null;
	if (teamProviderId && !teamProvider) {
		logger.warn('OIDC callback: per-team provider no longer enabled', { teamProviderId });
		throw redirect(303, '/login?error=oauth_failed');
	}

	// The env provider is required only on the non-team path.
	if (!teamProvider && !isOidcOAuthConfigured()) {
		return new Response('OIDC sign-in is not configured.', { status: 503 });
	}

	const oidcConfig = teamProvider?.config as
		| { issuer: string; clientId: string; clientSecret: string }
		| undefined;
	const issuer = oidcConfig ? oidcConfig.issuer : config.oidcIssuer;
	const clientId = oidcConfig ? oidcConfig.clientId : config.oidcClientId;
	const clientSecret = oidcConfig ? oidcConfig.clientSecret : config.oidcClientSecret;

	const pkceOpts = oauthPkceCookieOptions();

	if (!code || !state || !storedState || !codeVerifier || state !== storedState) {
		throw redirect(303, '/login?error=oauth_state');
	}

	if (url.searchParams.get('error')) {
		throw redirect(303, '/login?error=oauth_denied');
	}

	let discovery;
	try {
		discovery = await getOidcDiscovery(issuer);
	} catch (err) {
		logger.error('OIDC discovery failed in callback', { error: err });
		throw redirect(303, '/login?error=oauth_failed');
	}

	const base = appBaseUrl();
	const client = new OAuth2Client(clientId, clientSecret, `${base}/auth/oidc/callback`);

	// A3-M-28: arctic POSTs the client_secret + authorization code straight to
	// `token_endpoint` with a bare fetch — it does NOT go through safeOutboundFetch.
	// The endpoint comes from the discovery JSON (issuer-controlled), so a
	// compromised/misconfigured issuer could point it at an internal host and
	// exfiltrate the secret + code. Re-validate it here, mirroring the userinfo
	// re-validation below, before the exchange runs.
	try {
		await assertSafeOutboundUrl(discovery.token_endpoint, {
			requireHttps: true,
			denyCredentials: true,
		});
	} catch (err) {
		if (err instanceof SsrfError) {
			logger.warn('OIDC token_endpoint rejected by SSRF guard', { reason: err.code });
			throw redirect(303, '/login?error=oauth_failed');
		}
		throw err;
	}

	let accessToken: string;
	let idTokenJwt: string | null = null;
	try {
		const tokens = await client.validateAuthorizationCode(
			discovery.token_endpoint,
			code,
			codeVerifier
		);
		accessToken = tokens.accessToken();
		try {
			idTokenJwt = tokens.idToken();
		} catch {
			idTokenJwt = null;
		}
	} catch (err) {
		if (err instanceof OAuth2RequestError) {
			logger.warn('OIDC token exchange failed', {
				description: err.description,
				code: err.code,
			});
		} else {
			logger.error('OIDC token exchange error', { error: err });
		}
		// E4.4 — OIDC token exchange failure is a security-relevant auth failure.
		getErrorTracker().captureMessage('OIDC token exchange failed', {
			level: 'warning',
			tags: { provider: 'oidc' },
			extra: {
				error:
					err instanceof OAuth2RequestError
						? (err.code ?? err.description)
						: err instanceof Error
							? err.message
							: String(err),
			},
		});
		throw redirect(303, '/login?error=oauth_failed');
	}

	const profile = await resolveOidcProfile(discovery, accessToken, idTokenJwt, issuer, clientId);
	if (!profile) {
		logger.warn('OIDC: could not resolve email');
		throw redirect(303, '/login?error=oauth_email');
	}

	// E1.1 — on the per-team path, enforce the provider/team allowed-domain list.
	if (teamProvider && !emailDomainAllowed(profile.email, teamProvider.allowedDomains)) {
		logger.warn('OIDC: email domain not allowed for this provider', {
			teamId: teamProvider.teamId,
		});
		throw redirect(303, '/login?error=oauth_domain');
	}

	try {
		const user = await findOrCreateUser(locals.db, profile.email, {
			displayName: profile.name,
		});
		// E2.4 — JIT provisioning: bind a not-yet-assigned user to the SSO team.
		// Guarded on teamId IS NULL so an existing member is never reassigned.
		if (teamProvider) {
			await locals.db
				.update(users)
				.set({ teamId: teamProvider.teamId, updatedAt: new Date() })
				.where(and(eq(users.id, user.id), isNull(users.teamId)));

			// A3-H-1: the bind above is a no-op for a user who already belongs to
			// ANOTHER team — refuse to mint a session for them, otherwise a team
			// admin's IdP could assert any victim's email and log in AS that
			// cross-tenant user (email-matched takeover).
			const [bound] = await locals.db
				.select({ teamId: users.teamId })
				.from(users)
				.where(eq(users.id, user.id))
				.limit(1);
			if (bound?.teamId !== teamProvider.teamId) {
				logger.warn('OIDC: email resolves to a different team — login refused', {
					teamProvider: teamProvider.teamId,
				});
				throw redirect(303, '/login?error=account_team_mismatch');
			}
		}
		// A3-L-1: only treat the SSO login as MFA-satisfied if the IdP asserted it
		// (amr/acr). Without a signal we record `sso_no_mfa`, which the enforce-MFA
		// gate does NOT exempt — the user then needs a local factor.
		let ssoAuthMethod: 'sso' | 'sso_no_mfa' = 'sso_no_mfa';
		if (idTokenJwt) {
			try {
				const claims = decodeIdToken(idTokenJwt) as Record<string, unknown>;
				if (oidcClaimsIndicateMfa(claims)) ssoAuthMethod = 'sso';
			} catch {
				// Unreadable/absent ID token → no MFA signal → leave as sso_no_mfa.
			}
		}
		const sessionId = await createLoginSession(locals.db, user.id, ssoAuthMethod);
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
		logger.info('User signed in via OIDC', {
			userId: user.id,
			teamProvider: teamProvider ? teamProvider.teamId : null,
		});
	} catch (err) {
		// Let intentional redirects (e.g. the A3-H-1 team-mismatch refusal above)
		// propagate instead of being rewritten to a generic oauth_failed.
		if (isRedirect(err)) throw err;
		if (err instanceof RegistrationDisabledError) {
			throw redirect(303, '/login?error=registration_disabled');
		}
		logger.error('OIDC session creation failed', { error: err });
		throw redirect(303, '/login?error=oauth_failed');
	}

	const nextRaw = cookies.get(OAUTH_NEXT_COOKIE);
	cookies.delete(OAUTH_NEXT_COOKIE, { path: '/' });
	const next = nextRaw && isSafeOAuthRedirectPath(nextRaw) ? nextRaw : '/home';
	throw redirect(303, next);
};
