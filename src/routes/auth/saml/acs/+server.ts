import { redirect, isRedirect, type RequestHandler } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import { findOrCreateUser, RegistrationDisabledError } from '$lib/server/auth/magic-link';
import {
	createLoginSession,
	SESSION_COOKIE,
	SESSION_COOKIE_MAX_AGE_SEC,
} from '$lib/server/auth/session';
import {
	getEnabledProviderById,
	emailDomainAllowed,
	type SamlProviderConfig,
} from '$lib/server/services/identity-providers';
import { buildSamlInstance } from '$lib/server/auth/saml/sp';
import {
	samlAuthnContextIndicatesMfa,
	extractSamlAuthnContextClassRef,
} from '$lib/server/auth/mfa-signal';
import { redisSamlCache } from '$lib/server/auth/saml/cache';
import { consumeSamlLoginContext } from '$lib/server/auth/saml/login-context';
import { extractSamlEmail, extractSamlName } from '$lib/server/auth/saml/profile';
import { users } from '$lib/server/db/schema';
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '$lib/i18n-config';
import { isSafeOAuthRedirectPath, oauthPkceCookieOptions } from '$lib/server/auth/oauth-helpers';

/**
 * SAML Assertion Consumer Service (E2.2 stage c).
 *
 * One fixed endpoint for all teams. The provider is recovered from the
 * single-use RelayState login context (not from the assertion), then the
 * assertion is validated by node-saml against THAT provider's pinned cert:
 * signature (incl. XSW multi-assertion rejection), Issuer = idpEntityId,
 * Audience = our entityID, NotBefore/NotOnOrAfter (± clock skew), InResponseTo
 * (single-use Redis cache → replay defence) and a Success status. We then own:
 * email extraction, domain enforcement (E1.1), and JIT provisioning (E2.4).
 */
export const POST: RequestHandler = async ({ request, cookies, locals }) => {
	const form = await request.formData();
	const samlResponse = form.get('SAMLResponse');
	const relayState = form.get('RelayState');

	if (typeof samlResponse !== 'string' || typeof relayState !== 'string') {
		throw redirect(303, '/login?error=oauth_failed');
	}

	// Single-use login context binds the response to a flow we started.
	const ctx = await consumeSamlLoginContext(relayState);
	if (!ctx) {
		logger.warn('SAML ACS: missing/expired RelayState context');
		throw redirect(303, '/login?error=oauth_state');
	}

	const provider = await getEnabledProviderById(locals.db, ctx.providerId, 'saml');
	if (!provider) {
		logger.warn('SAML ACS: provider no longer enabled', { providerId: ctx.providerId });
		throw redirect(303, '/login?error=oauth_failed');
	}
	const samlConfig = provider.config as SamlProviderConfig;

	let email: string;
	let name: string | undefined;
	// A3-L-1: SSO is only MFA-satisfied if the IdP's assertion says so.
	let samlAuthMethod: 'sso' | 'sso_no_mfa' = 'sso_no_mfa';
	try {
		const saml = buildSamlInstance(samlConfig, redisSamlCache());
		const { profile } = await saml.validatePostResponseAsync({ SAMLResponse: samlResponse });
		if (!profile) {
			logger.warn('SAML ACS: no profile in response');
			throw redirect(303, '/login?error=oauth_failed');
		}
		const resolved = extractSamlEmail(profile, samlConfig.emailAttribute);
		if (!resolved) {
			logger.warn('SAML ACS: could not resolve email from assertion');
			throw redirect(303, '/login?error=oauth_email');
		}
		email = resolved;
		name = extractSamlName(profile);
		const classRef = extractSamlAuthnContextClassRef(profile.getAssertionXml?.());
		if (samlAuthnContextIndicatesMfa(classRef)) samlAuthMethod = 'sso';
	} catch (err) {
		// Re-throw SvelteKit redirects; everything else is a validation failure.
		if (err && typeof err === 'object' && 'status' in err && 'location' in err) throw err;
		logger.warn('SAML ACS: assertion validation failed', {
			error: err instanceof Error ? err.message : String(err),
			teamId: provider.teamId,
		});
		// E4.4 — a rejected/forged SAML assertion is a security-relevant auth
		// failure worth surfacing to the error tracker (no-op unless configured).
		getErrorTracker().captureMessage('SAML assertion validation failed', {
			level: 'warning',
			tags: { provider: 'saml', teamId: provider.teamId },
			extra: { error: err instanceof Error ? err.message : String(err) },
		});
		throw redirect(303, '/login?error=oauth_failed');
	}

	// E1.1 — enforce the provider/team allowed-domain list.
	if (!emailDomainAllowed(email, provider.allowedDomains)) {
		logger.warn('SAML ACS: email domain not allowed', { teamId: provider.teamId });
		throw redirect(303, '/login?error=oauth_domain');
	}

	const pkceOpts = oauthPkceCookieOptions();
	try {
		const user = await findOrCreateUser(locals.db, email, { displayName: name });
		// E2.4 — JIT provisioning: bind a not-yet-assigned user to the SSO team.
		await locals.db
			.update(users)
			.set({ teamId: provider.teamId, updatedAt: new Date() })
			.where(and(eq(users.id, user.id), isNull(users.teamId)));

		// A3-H-1: fold membership into the auth decision. The bind above is a
		// no-op for a user who already belongs to ANOTHER team — refuse to mint a
		// session for them. Otherwise a team admin's IdP could assert any victim's
		// email and log in AS that cross-tenant user (email-matched takeover).
		const [bound] = await locals.db
			.select({ teamId: users.teamId })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);
		if (bound?.teamId !== provider.teamId) {
			logger.warn('SAML ACS: email resolves to a different team — login refused', {
				teamId: provider.teamId,
			});
			throw redirect(303, '/login?error=account_team_mismatch');
		}

		const sessionId = await createLoginSession(locals.db, user.id, samlAuthMethod);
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
		logger.info('User signed in via SAML', { userId: user.id, teamId: provider.teamId });
	} catch (err) {
		// Let intentional redirects (e.g. the A3-H-1 team-mismatch refusal above)
		// propagate instead of being rewritten to a generic oauth_failed.
		if (isRedirect(err)) throw err;
		if (err instanceof RegistrationDisabledError) {
			throw redirect(303, '/login?error=registration_disabled');
		}
		logger.error('SAML ACS: session creation failed', { error: err });
		throw redirect(303, '/login?error=oauth_failed');
	}

	const next = ctx.next && isSafeOAuthRedirectPath(ctx.next) ? ctx.next : '/home';
	throw redirect(303, next);
};
