import type { RequestHandler } from '@sveltejs/kit';

/**
 * SAML Single Logout (SLO) — NOT YET IMPLEMENTED (E2.2 deferred item).
 *
 * SLO (signed SP- and IdP-initiated LogoutRequest/LogoutResponse) is a tracked
 * open item, deliberately stubbed for the MVP rather than silently missing. See
 * `internal/saml-design-e2.2.md` §10. Until built, sign-out is local-session
 * only; the IdP session is not terminated.
 */
const notImplemented = () =>
	new Response('SAML Single Logout is not implemented yet.', {
		status: 501,
		headers: { 'Content-Type': 'text/plain; charset=utf-8' },
	});

export const GET: RequestHandler = notImplemented;
export const POST: RequestHandler = notImplemented;
