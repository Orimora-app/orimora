import { redirect, type RequestHandler } from '@sveltejs/kit';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { resolveSamlLoginProvider } from '#lib/server/services/identity-providers.ts';
import { buildSamlInstance, hasSamlSpKey } from '#lib/server/auth/saml/sp.ts';
import { redisSamlCache } from '#lib/server/auth/saml/cache.ts';
import { createSamlLoginContext } from '#lib/server/auth/saml/login-context.ts';
import { isSafeOAuthRedirectPath } from '#lib/server/auth/oauth-helpers.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * SAML SP-initiated login (E2.2 stage b).
 *
 * Resolves the team's SAML provider (?team=<slug> primary-by ?login_hint=<email>
 * domain), builds a signed AuthnRequest, stashes a single-use login context
 * (provider id + return path) under an opaque RelayState token, and redirects to
 * the IdP. The AuthnRequest id is recorded in Redis (via node-saml) so the ACS
 * can enforce InResponseTo.
 */
export const GET: RequestHandler = async ({ url, getClientAddress, locals }) => {
	const { allowed } = await checkRateLimit(`auth:saml:${getClientAddress()}`, {
		max: 30,
		window: 60,
		failClosed: true,
	});
	if (!allowed) {
		return new Response('Too many requests. Please try again shortly.', { status: 429 });
	}

	const teamSlug = url.searchParams.get('team');
	const loginHint = url.searchParams.get('login_hint');
	const provider = await resolveSamlLoginProvider(locals.db, { email: loginHint, teamSlug });
	if (!provider) {
		return new Response('SAML sign-in is not configured for this team.', { status: 503 });
	}
	if (!hasSamlSpKey()) {
		logger.error('SAML login requested but SP signing key is not configured');
		return new Response('SAML sign-in is not available on this server.', { status: 503 });
	}

	const rawNext = url.searchParams.get('next');
	const next = rawNext && isSafeOAuthRedirectPath(rawNext) ? rawNext : undefined;
	const relayState = await createSamlLoginContext({ providerId: provider.providerId, next });

	try {
		const saml = buildSamlInstance(provider.config, redisSamlCache());
		const authUrl = await saml.getAuthorizeUrlAsync(relayState, undefined, {});
		// External by nature: the identity provider's sign-on endpoint, and no other origin.
		throw redirect(302, authUrl, { external: [new URL(provider.config.idpSsoUrl).origin] });
	} catch (err) {
		// Re-throw SvelteKit redirects; only genuine errors land here.
		if (err && typeof err === 'object' && 'status' in err && 'location' in err) throw err;
		logger.error('SAML AuthnRequest generation failed', {
			error: err,
			teamId: provider.teamId,
		});
		return new Response('Could not start SAML sign-in.', { status: 503 });
	}
};
