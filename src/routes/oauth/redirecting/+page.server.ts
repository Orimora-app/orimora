import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { isMcpOAuthEnabled } from '#lib/server/config.ts';
import {
	resolveTrustedRedirect,
	buildSuccessRedirect,
	buildErrorRedirect,
	type AuthorizeErrorCode,
} from '#lib/server/auth/oauth/authorize.ts';

const ERROR_CODES: readonly AuthorizeErrorCode[] = [
	'invalid_request',
	'unsupported_response_type',
	'invalid_scope',
	'access_denied',
];

/**
 * Same-origin interstitial between the consent form POST and the client's
 * redirect_uri. Browsers enforce the `form-action` CSP directive across EVERY
 * hop of a form-submission redirect chain — and the chain behind an MCP
 * client's callback is outside our control (observed 2026-08-16:
 * `claude.ai/api/mcp/auth_callback` itself answers 307 → another URL, which
 * blocked the consent flow despite the widened form-action). The approve/deny
 * actions therefore 303 HERE (allowed by `form-action 'self'`), and this page
 * performs the final cross-origin hop as a client-side navigation, which
 * `form-action` does not apply to.
 *
 * Open-redirect guard: the target is rebuilt server-side from the query
 * params, and only after `resolveTrustedRedirect` confirmed the redirect_uri
 * EXACTLY matches one registered for the client — this page can never forward
 * anywhere a client did not register at DCR time.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!isMcpOAuthEnabled()) error(404, 'OAuth is disabled');
	// Only reachable as the hop right after the consent POST, where a session
	// always exists. Fail closed for anonymous callers.
	if (!locals.user) redirect(303, '/login');

	const clientId = url.searchParams.get('client_id');
	const redirectUri = url.searchParams.get('redirect_uri');
	if (!clientId || !redirectUri) error(400, 'Missing client_id or redirect_uri');

	const trusted = await resolveTrustedRedirect(locals.db, clientId, redirectUri);
	if (!trusted) error(400, 'Invalid client or redirect_uri');

	const state = url.searchParams.get('state');
	const code = url.searchParams.get('code');

	let target: string;
	if (code) {
		target = buildSuccessRedirect(redirectUri, code, state);
	} else {
		const rawError = url.searchParams.get('error');
		const errorCode: AuthorizeErrorCode = ERROR_CODES.includes(rawError as AuthorizeErrorCode)
			? (rawError as AuthorizeErrorCode)
			: 'access_denied';
		target = buildErrorRedirect(
			redirectUri,
			errorCode,
			url.searchParams.get('error_description') ?? 'request denied',
			state
		);
	}

	return { target, clientName: trusted.clientName };
};
