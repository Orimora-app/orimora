import { redirect, isRedirect, type RequestHandler } from '@sveltejs/kit';
import {
	RegistrationDisabledError,
	registrationErrorCode,
} from '$lib/server/auth/account-creation';
import {
	CrossTenantAccountError,
	ExternalLoginError,
	issuerKeys,
	resolveExternalLogin,
} from '$lib/server/services/auth/external-login';
import {
	completeLogin,
	mfaChallengePath,
	type LoginOutcome,
} from '$lib/server/auth/complete-login';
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
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import { isSafeOAuthRedirectPath } from '$lib/server/auth/oauth-helpers';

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
	let subject: string;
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
		// The NameID is the provider's handle for the account. With the
		// `emailAddress` format it is the address itself; `persistent` makes it a
		// stable id that survives a change of address.
		subject = profile.nameID || resolved;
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

	let outcome: LoginOutcome;
	try {
		// Account resolution, JIT binding and the A3-H-1 cross-team guard live in
		// resolveExternalLogin, shared with OIDC and Google. SAML is always
		// per-team, and its signed assertion vouches for the address.
		const user = await resolveExternalLogin(locals.db, {
			issuerKey: issuerKeys.teamProvider(ctx.providerId),
			identity: { subject, email, emailVerified: null, name },
			emailTrusted: true,
			teamId: provider.teamId,
		});

		outcome = await completeLogin(locals.db, cookies, user, samlAuthMethod);
		logger.info('User signed in via SAML', { userId: user.id, teamId: provider.teamId });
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
		// H-1: known business outcomes handled above; anything left is an unexpected
		// (most likely DB) failure — escalate so a sign-in outage is visible.
		logger.error('SAML ACS: session creation failed', { error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.saml.session',
		});
		throw redirect(303, '/login?error=oauth_failed');
	}

	const next = ctx.next && isSafeOAuthRedirectPath(ctx.next) ? ctx.next : null;
	if (outcome === 'mfa_pending') throw redirect(303, mfaChallengePath(next));
	throw redirect(303, next ?? '/home');
};
