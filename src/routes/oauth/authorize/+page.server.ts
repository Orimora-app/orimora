import type { PageServerLoad, Actions } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { isMcpOAuthEnabled } from '#lib/server/config.ts';
import { isMcpEnabled, getTeam } from '#lib/server/services/teams.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import {
	validateAuthorizeRequest,
	hasValidConsent,
	recordConsent,
	issueAuthorizationCode,
	buildSuccessRedirect,
	AuthorizeError,
	InvalidClientError,
	type AuthorizeRequest,
} from '#lib/server/auth/oauth/authorize.ts';

/**
 * /oauth/authorize — Authorization endpoint with a consent screen.
 *
 * `load` (GET) validates the request, bounces to /login when unauthenticated,
 * skips the prompt when a matching consent already exists, and otherwise renders
 * the consent UI. The form `actions` (POST) mint or deny the code. Hidden form
 * fields carry the request params, but the action RE-VALIDATES them server-side
 * — the client can't smuggle a wider scope or a foreign redirect_uri past it.
 */

function readParams(url: URL): AuthorizeRequest {
	const p = url.searchParams;
	return {
		responseType: p.get('response_type'),
		clientId: p.get('client_id'),
		redirectUri: p.get('redirect_uri'),
		codeChallenge: p.get('code_challenge'),
		codeChallengeMethod: p.get('code_challenge_method'),
		scope: p.get('scope'),
		state: p.get('state'),
	};
}

/**
 * 303 to the same-origin `/oauth/redirecting` interstitial, which validates
 * the pair again and performs the final cross-origin hop client-side.
 * Form-submission redirect chains are checked against `form-action` at EVERY
 * hop — including hops the client adds behind its callback (claude.ai answers
 * 307 → another URL, observed 2026-08-16), which we can neither predict nor
 * whitelist. A same-origin hop is always allowed by `form-action 'self'`.
 */
function interstitialRedirect(params: Record<string, string | null>): never {
	const q = new URLSearchParams();
	for (const [k, v] of Object.entries(params)) {
		if (v !== null) q.set(k, v);
	}
	redirect(303, `/oauth/redirecting?${q.toString()}`);
}

/** Map an AuthorizeError to the interstitial carrying the OAuth error params. */
function denyRedirect(req: AuthorizeRequest, err: AuthorizeError): never {
	interstitialRedirect({
		client_id: req.clientId,
		redirect_uri: req.redirectUri,
		error: err.code,
		error_description: err.message,
		state: req.state,
	});
}

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!isMcpOAuthEnabled()) error(404, 'OAuth is disabled');

	const req = readParams(url);

	// Require an authenticated session; resume here after login.
	if (!locals.user) {
		const next = `/oauth/authorize${url.search}`;
		redirect(303, `/login?next=${encodeURIComponent(next)}`);
	}
	if (!locals.user.teamId) {
		error(400, 'Finish onboarding (join or create a team) before authorizing an app.');
	}
	const teamId = locals.user.teamId;

	// Validate the request. InvalidClientError → local error page (untrusted
	// redirect_uri); AuthorizeError → redirect back to the trusted redirect_uri.
	let validated;
	try {
		validated = await validateAuthorizeRequest(locals.db, req);
	} catch (err) {
		if (err instanceof InvalidClientError) error(400, err.message);
		if (err instanceof AuthorizeError) denyRedirect(req, err);
		throw err;
	}

	// MCP must be enabled for the team (same gate as the API-key path).
	if (!(await isMcpEnabled(locals.db, teamId))) {
		denyRedirect(
			req,
			new AuthorizeError('access_denied', 'MCP is disabled for your team', true)
		);
	}

	// Skip the prompt when the user already consented to this client+scope.
	if (
		await hasValidConsent(locals.db, locals.user.id, validated.client.clientId, validated.scope)
	) {
		const code = await issueAuthorizationCode(locals.db, {
			client: validated.client,
			userId: locals.user.id,
			teamId,
			redirectUri: validated.redirectUri,
			scope: validated.scope,
			codeChallenge: validated.codeChallenge,
		});
		await logAuditEvent(locals.db, {
			teamId,
			actorId: locals.user.id,
			action: 'oauth.authorize_granted',
			resourceType: 'oauth_client',
			resourceId: validated.client.id,
			metadata: {
				scope: validated.scope,
				skippedConsent: true,
				clientId: validated.client.clientId,
			},
		});
		// Direct redirect is fine HERE: this is a GET navigation (skipped
		// consent), not a form submission — `form-action` does not apply.
		// External by nature: the client's registered redirect URI, and no other origin.
		redirect(302, buildSuccessRedirect(validated.redirectUri, code, validated.state), {
			external: [new URL(validated.redirectUri).origin],
		});
	}

	const team = await getTeam(locals.db, teamId);
	await logAuditEvent(locals.db, {
		teamId,
		actorId: locals.user.id,
		action: 'oauth.authorize_consent_shown',
		resourceType: 'oauth_client',
		resourceId: validated.client.id,
		metadata: { scope: validated.scope, clientId: validated.client.clientId },
	});

	return {
		clientName: validated.client.clientName,
		teamName: team?.name ?? 'your team',
		// Scope IDs only — the page resolves localized labels via paraglide.
		scopes: validated.scope.split(' ').filter(Boolean),
		// Echoed back as hidden fields; the action re-validates them.
		params: {
			response_type: req.responseType ?? '',
			client_id: req.clientId ?? '',
			redirect_uri: req.redirectUri ?? '',
			code_challenge: req.codeChallenge ?? '',
			code_challenge_method: req.codeChallengeMethod ?? '',
			scope: validated.scope,
			state: req.state ?? '',
		},
	};
};

export const actions: Actions = {
	approve: async ({ request, locals }) => {
		if (!isMcpOAuthEnabled()) error(404, 'OAuth is disabled');
		if (!locals.user?.teamId) error(401, 'Not authenticated');
		const teamId = locals.user.teamId;
		const form = await request.formData();
		const req: AuthorizeRequest = {
			responseType: (form.get('response_type') as string) ?? null,
			clientId: (form.get('client_id') as string) ?? null,
			redirectUri: (form.get('redirect_uri') as string) ?? null,
			codeChallenge: (form.get('code_challenge') as string) ?? null,
			codeChallengeMethod: (form.get('code_challenge_method') as string) ?? null,
			scope: (form.get('scope') as string) ?? null,
			state: (form.get('state') as string) ?? null,
		};

		let validated;
		try {
			validated = await validateAuthorizeRequest(locals.db, req);
		} catch (err) {
			if (err instanceof InvalidClientError) error(400, err.message);
			if (err instanceof AuthorizeError) denyRedirect(req, err);
			throw err;
		}

		if (!(await isMcpEnabled(locals.db, teamId))) {
			denyRedirect(
				req,
				new AuthorizeError('access_denied', 'MCP is disabled for your team', true)
			);
		}

		await recordConsent(locals.db, locals.user.id, validated.client.clientId, validated.scope);
		const code = await issueAuthorizationCode(locals.db, {
			client: validated.client,
			userId: locals.user.id,
			teamId,
			redirectUri: validated.redirectUri,
			scope: validated.scope,
			codeChallenge: validated.codeChallenge,
		});
		await logAuditEvent(locals.db, {
			teamId,
			actorId: locals.user.id,
			action: 'oauth.authorize_granted',
			resourceType: 'oauth_client',
			resourceId: validated.client.id,
			metadata: { scope: validated.scope, clientId: validated.client.clientId },
		});
		interstitialRedirect({
			client_id: validated.client.clientId,
			redirect_uri: validated.redirectUri,
			code,
			state: validated.state,
		});
	},

	deny: async ({ request, locals }) => {
		if (!isMcpOAuthEnabled()) error(404, 'OAuth is disabled');
		const form = await request.formData();
		const redirectUri = form.get('redirect_uri');
		const clientId = form.get('client_id');
		const state = (form.get('state') as string) ?? null;
		if (typeof redirectUri !== 'string' || typeof clientId !== 'string') {
			error(400, 'Missing client_id or redirect_uri');
		}

		// Only redirect to a redirect_uri we can re-validate against the client.
		// validateAuthorizeRequest validates client + redirect_uri BEFORE any
		// redirectable error, so reaching here (or an AuthorizeError) means the
		// redirect_uri is trusted; an InvalidClientError means it is not.
		let trusted = false;
		try {
			await validateAuthorizeRequest(locals.db, {
				responseType: 'code',
				clientId,
				redirectUri,
				codeChallenge: 'x',
				codeChallengeMethod: 'S256',
				scope: null,
				state,
			});
			trusted = true;
		} catch (err) {
			if (err instanceof AuthorizeError) trusted = true;
			else if (err instanceof InvalidClientError) error(400, err.message);
			else throw err;
		}

		if (!trusted) error(400, 'Invalid client or redirect_uri');
		if (locals.user?.teamId) {
			await logAuditEvent(locals.db, {
				teamId: locals.user.teamId,
				actorId: locals.user.id,
				action: 'oauth.authorize_denied',
				resourceType: 'oauth_client',
				// resource_id is uuid-typed; the OAuth client_id is a base64url
				// string, so it goes in metadata (no validated.client uuid here).
				metadata: { clientId },
			});
		}
		interstitialRedirect({
			client_id: clientId,
			redirect_uri: redirectUri,
			error: 'access_denied',
			error_description: 'user denied the request',
			state,
		});
	},
};
