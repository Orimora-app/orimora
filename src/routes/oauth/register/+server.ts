import type { RequestHandler } from '@sveltejs/kit';

import { config, isMcpOAuthEnabled, oauthIssuer } from '#lib/server/config.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { pseudonymiseIpForLogs } from '#lib/server/auth/log-pii.ts';
import {
	registerClient,
	ClientRegistrationError,
} from '#lib/server/auth/oauth/client-registration.ts';

/**
 * POST /oauth/register — Dynamic Client Registration (RFC 7591).
 *
 * Open registration is a spam vector, so it is per-IP rate limited (fail-closed:
 * a Redis outage blocks new registrations rather than letting the floodgate
 * open). Public clients only — no client_secret is issued.
 */
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	if (!isMcpOAuthEnabled()) {
		return Response.json({ error: 'oauth_disabled' }, { status: 404, headers: NO_STORE });
	}

	const ipRaw = event.getClientAddress();
	const ip = pseudonymiseIpForLogs(ipRaw); // A3-L-18: hashed for the logger
	const { allowed } = await checkRateLimit(`oauth-register:${ipRaw}`, {
		max: config.oauth.registerRateLimitPerHour,
		window: 3600,
		failClosed: true,
	});
	if (!allowed) {
		logger.warn('oauth.register_rate_limited', { ip });
		return Response.json(
			{
				error: 'temporarily_unavailable',
				error_description: 'registration rate limit reached',
			},
			{ status: 429, headers: { ...NO_STORE, 'Retry-After': '3600' } }
		);
	}

	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		return Response.json(
			{ error: 'invalid_client_metadata', error_description: 'request body must be JSON' },
			{ status: 400, headers: NO_STORE }
		);
	}
	if (typeof body !== 'object' || body === null) {
		return Response.json(
			{
				error: 'invalid_client_metadata',
				error_description: 'request body must be a JSON object',
			},
			{ status: 400, headers: NO_STORE }
		);
	}

	const b = body as Record<string, unknown>;
	try {
		const client = await registerClient(event.locals.db, {
			clientName: b.client_name,
			redirectUris: b.redirect_uris,
			scope: b.scope,
			tokenEndpointAuthMethod: b.token_endpoint_auth_method,
			softwareId: b.software_id,
			softwareVersion: b.software_version,
		});

		logger.info('oauth.client_registered', {
			clientId: client.clientId,
			clientName: client.clientName,
			redirectCount: client.redirectUris.length,
			softwareId: client.softwareId ?? undefined,
		});

		// RFC 7591 §3.2.1 success response.
		return Response.json(
			{
				client_id: client.clientId,
				client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
				client_name: client.clientName,
				redirect_uris: client.redirectUris,
				scope: client.scope,
				token_endpoint_auth_method: 'none',
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				registration_client_uri: `${oauthIssuer()}/oauth/register`,
			},
			{ status: 201, headers: NO_STORE }
		);
	} catch (err) {
		if (err instanceof ClientRegistrationError) {
			return Response.json(
				{ error: err.code, error_description: err.message },
				{ status: 400, headers: NO_STORE }
			);
		}
		logger.error('oauth.register_failed', {
			error: err instanceof Error ? err.message : String(err),
		});
		return Response.json(
			{ error: 'invalid_client_metadata', error_description: 'registration failed' },
			{ status: 400, headers: NO_STORE }
		);
	}
};
