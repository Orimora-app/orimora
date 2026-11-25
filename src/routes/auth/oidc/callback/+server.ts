import { OAuth2Client, OAuth2RequestError } from 'arctic';
import { redirect, isRedirect, type RequestHandler } from '@sveltejs/kit';
import { config, isOidcOAuthConfigured } from '$lib/server/config';
import {
	RegistrationDisabledError,
	registrationErrorCode,
} from '$lib/server/auth/account-creation';
import {
	CrossTenantAccountError,
	emailTrust,
	ExternalLoginError,
	issuerKeys,
	resolveExternalLogin,
} from '$lib/server/services/auth/external-login';
import {
	completeLogin,
	mfaChallengePath,
	type LoginOutcome,
} from '$lib/server/auth/complete-login';
import { getOidcDiscovery } from '$lib/server/auth/oidc-discovery';
import {
	IdTokenError,
	identityFromClaims,
	needsUserinfo,
	verifyIdToken,
	type ExternalIdentity,
} from '$lib/server/auth/oidc-claims';
import { oidcClaimsIndicateMfa } from '$lib/server/auth/mfa-signal';
import {
	getEnabledProviderById,
	emailDomainAllowed,
} from '$lib/server/services/identity-providers';
import { safeOutboundFetch } from '$lib/server/utils/safe-outbound-fetch';
import { assertSafeOutboundUrl, SsrfError } from '$lib/server/utils/ssrf';
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import {
	appBaseUrl,
	isSafeOAuthRedirectPath,
	OIDC_OAUTH_STATE_COOKIE,
	OIDC_OAUTH_VERIFIER_COOKIE,
	OIDC_OAUTH_NONCE_COOKIE,
	OIDC_OAUTH_TEAM_COOKIE,
	OAUTH_NEXT_COOKIE,
} from '$lib/server/auth/oauth-helpers';

/**
 * Asks the userinfo endpoint, for a verified ID token that carries no address.
 * Returns `null` when the provider has none or does not answer.
 *
 * The endpoint comes from the discovery JSON. A compromised provider could put
 * an internal URL there to pivot through the access token, so it goes through
 * the SSRF guard like every other outbound request.
 */
async function fetchUserinfo(
	endpoint: string | undefined,
	accessToken: string
): Promise<Record<string, unknown> | null> {
	if (!endpoint) return null;
	let res: Response;
	try {
		({ response: res } = await safeOutboundFetch(endpoint, {
			redirect: 'error',
			init: { headers: { Authorization: `Bearer ${accessToken}` } },
		}));
	} catch (err) {
		if (err instanceof SsrfError) {
			logger.warn('OIDC userinfo_endpoint rejected by SSRF guard', { code: err.code });
			return null;
		}
		throw err;
	}
	if (!res.ok) return null;
	const body: unknown = await res.json();
	if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
	return body as Record<string, unknown>;
}

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get(OIDC_OAUTH_STATE_COOKIE);
	const codeVerifier = cookies.get(OIDC_OAUTH_VERIFIER_COOKIE);
	const nonce = cookies.get(OIDC_OAUTH_NONCE_COOKIE);
	const teamProviderId = cookies.get(OIDC_OAUTH_TEAM_COOKIE);

	cookies.delete(OIDC_OAUTH_STATE_COOKIE, { path: '/' });
	cookies.delete(OIDC_OAUTH_VERIFIER_COOKIE, { path: '/' });
	cookies.delete(OIDC_OAUTH_NONCE_COOKIE, { path: '/' });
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
		{ issuer: string; clientId: string; clientSecret: string } | undefined;
	const issuer = oidcConfig ? oidcConfig.issuer : config.oidcIssuer;
	const clientId = oidcConfig ? oidcConfig.clientId : config.oidcClientId;
	const clientSecret = oidcConfig ? oidcConfig.clientSecret : config.oidcClientSecret;

	if (!code || !state || !storedState || !codeVerifier || !nonce || state !== storedState) {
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

	let claims: Record<string, unknown>;
	let identity: ExternalIdentity;
	try {
		claims = verifyIdToken(idTokenJwt, { issuers: [issuer], clientId, nonce });
		identity = identityFromClaims(
			claims,
			needsUserinfo(claims)
				? await fetchUserinfo(discovery.userinfo_endpoint, accessToken)
				: null
		);
	} catch (err) {
		if (!(err instanceof IdTokenError)) throw err;
		logger.warn('OIDC sign-in refused: ID token rejected', { reason: err.reason });
		getErrorTracker().captureMessage('OIDC ID token rejected', {
			level: 'warning',
			tags: { provider: 'oidc' },
			extra: { reason: err.reason },
		});
		throw redirect(303, '/login?error=oauth_failed');
	}
	// E1.1 — on the per-team path, enforce the provider/team allowed-domain list.
	// An identity without an address only gets past this when it is already
	// linked; resolveExternalLogin refuses it otherwise.
	if (
		teamProvider &&
		identity.email &&
		!emailDomainAllowed(identity.email, teamProvider.allowedDomains)
	) {
		logger.warn('OIDC: email domain not allowed for this provider', {
			teamId: teamProvider.teamId,
		});
		throw redirect(303, '/login?error=oauth_domain');
	}

	let outcome: LoginOutcome;
	try {
		// Account resolution, JIT binding and the A3-H-1 cross-team guard live in
		// resolveExternalLogin so OIDC, SAML and Google share one implementation.
		// The instance-wide provider passes teamId: null → no team binding.
		const user = await resolveExternalLogin(locals.db, {
			issuerKey:
				teamProvider && teamProviderId
					? issuerKeys.teamProvider(teamProviderId)
					: issuerKeys.envOidc(issuer),
			identity,
			emailTrusted: emailTrust.oidc(identity),
			teamId: teamProvider ? teamProvider.teamId : null,
		});
		// A3-L-1: only treat the SSO login as MFA-satisfied if the IdP asserted it
		// (amr/acr). Without a signal we record `sso_no_mfa`, which the enforce-MFA
		// gate does NOT exempt — the user then needs a local factor.
		const ssoAuthMethod = oidcClaimsIndicateMfa(claims) ? 'sso' : 'sso_no_mfa';
		outcome = await completeLogin(locals.db, cookies, user, ssoAuthMethod);
		logger.info('User signed in via OIDC', {
			userId: user.id,
			teamProvider: teamProvider ? teamProvider.teamId : null,
		});
	} catch (err) {
		// Let intentional redirects propagate instead of being rewritten to a
		// generic oauth_failed.
		if (isRedirect(err)) throw err;
		// A3-H-1: email resolves to a different team — refuse to mint a session.
		if (err instanceof CrossTenantAccountError) {
			throw redirect(303, '/login?error=account_team_mismatch');
		}
		if (err instanceof ExternalLoginError) {
			throw redirect(303, `/login?error=${err.code}`);
		}
		if (err instanceof RegistrationDisabledError) {
			throw redirect(303, `/login?error=${registrationErrorCode(err)}`);
		}
		// H-1: the known business outcomes are handled above; anything left is an
		// unexpected (most likely DB) failure — escalate so an outage during sign-in
		// is visible instead of every user just seeing a generic oauth_failed.
		logger.error('OIDC session creation failed', { error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.oidc.session',
		});
		throw redirect(303, '/login?error=oauth_failed');
	}

	const nextRaw = cookies.get(OAUTH_NEXT_COOKIE);
	cookies.delete(OAUTH_NEXT_COOKIE, { path: '/' });
	const next = nextRaw && isSafeOAuthRedirectPath(nextRaw) ? nextRaw : null;
	if (outcome === 'mfa_pending') throw redirect(303, mfaChallengePath(next));
	throw redirect(303, next ?? '/home');
};
