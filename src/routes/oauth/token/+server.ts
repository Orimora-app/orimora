import type { RequestHandler } from '@sveltejs/kit';

import { isMcpOAuthEnabled } from '#lib/server/config.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort, logAuditEvent } from '#lib/server/services/audit.ts';
import {
	grantAuthorizationCode,
	grantRefreshToken,
	TokenError,
	type TokenResult,
} from '#lib/server/auth/oauth/token.ts';

/**
 * POST /oauth/token — RFC 6749 §4.1.3 (authorization_code) + §6 (refresh_token).
 * Body is application/x-www-form-urlencoded. All responses are no-store.
 */
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' } as const;

function tokenErrorResponse(code: string, description: string, status = 400): Response {
	return Response.json(
		{ error: code, error_description: description },
		{ status, headers: NO_STORE }
	);
}

export const POST: RequestHandler = async (event) => {
	if (!isMcpOAuthEnabled()) {
		return tokenErrorResponse('invalid_request', 'OAuth is disabled', 404);
	}

	const ip = event.getClientAddress();
	const { allowed } = await checkRateLimit(`oauth-token:${ip}`, {
		max: 120,
		window: 60,
		failClosed: true,
	});
	if (!allowed) {
		return Response.json(
			{ error: 'temporarily_unavailable', error_description: 'rate limit reached' },
			{ status: 503, headers: NO_STORE }
		);
	}

	let form: FormData;
	try {
		form = await event.request.formData();
	} catch {
		return tokenErrorResponse(
			'invalid_request',
			'body must be application/x-www-form-urlencoded'
		);
	}
	const get = (k: string): string | null => {
		const v = form.get(k);
		return typeof v === 'string' ? v : null;
	};
	const grantType = get('grant_type');

	try {
		let result: TokenResult;
		if (grantType === 'authorization_code') {
			result = await grantAuthorizationCode(event.locals.db, {
				code: get('code'),
				redirectUri: get('redirect_uri'),
				clientId: get('client_id'),
				codeVerifier: get('code_verifier'),
			});
			await logAuditEvent(event.locals.db, {
				teamId: result.teamId,
				actorId: result.userId,
				action: 'oauth.token_issued',
				resourceType: 'oauth_token',
				metadata: { clientId: result.clientId, scope: result.scope },
				ipAddress: ip,
			});
		} else if (grantType === 'refresh_token') {
			result = await grantRefreshToken(event.locals.db, {
				refreshToken: get('refresh_token'),
				clientId: get('client_id'),
			});
			await logAuditEvent(event.locals.db, {
				teamId: result.teamId,
				actorId: result.userId,
				action: 'oauth.token_refreshed',
				resourceType: 'oauth_token',
				metadata: { clientId: result.clientId, scope: result.scope },
				ipAddress: ip,
			});
		} else {
			return tokenErrorResponse(
				'unsupported_grant_type',
				'grant_type must be authorization_code or refresh_token'
			);
		}

		return Response.json(
			{
				access_token: result.accessToken,
				token_type: 'Bearer',
				expires_in: result.expiresIn,
				refresh_token: result.refreshToken,
				scope: result.scope,
			},
			{ status: 200, headers: NO_STORE }
		);
	} catch (err) {
		if (err instanceof TokenError) {
			// Reuse-detection / failures carry a known user+team → audit them.
			if (err.context?.userId && err.context?.teamId) {
				await auditBestEffort(event.locals.db, {
					teamId: err.context.teamId,
					actorId: err.context.userId,
					action: err.context.reuse
						? 'oauth.refresh_reuse_detected'
						: 'oauth.token_failed',
					resourceType: 'oauth_token',
					metadata: {
						clientId: err.context.clientId,
						code: err.code,
						reason: err.message,
					},
					ipAddress: ip,
				});
			}
			if (err.context?.reuse) {
				logger.warn('oauth.refresh_reuse_detected', {
					clientId: err.context.clientId,
					userId: err.context.userId,
				});
			}
			return tokenErrorResponse(err.code, err.message);
		}
		logger.error('oauth.token_unhandled', {
			error: err instanceof Error ? err.message : String(err),
		});
		return tokenErrorResponse('invalid_request', 'token request failed');
	}
};
