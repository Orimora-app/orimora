import { auditClientAddress } from '#lib/server/api-helpers.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { isMcpOAuthEnabled } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { revokeToken } from '#lib/server/auth/oauth/token.ts';

/**
 * POST /oauth/revoke — RFC 7009. Body is application/x-www-form-urlencoded with
 * `token` (and optional `token_type_hint`). Per §2.2 the response is ALWAYS 200,
 * even for an unknown token — the hash lookup makes the access/refresh attempts
 * indistinguishable from outside, so this is not an enumeration oracle.
 */
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	if (!isMcpOAuthEnabled()) {
		return new Response(null, { status: 404, headers: NO_STORE });
	}

	let form: FormData;
	try {
		form = await event.request.formData();
	} catch {
		// Malformed body — still a 200 per spec (nothing to revoke).
		return new Response(null, { status: 200, headers: NO_STORE });
	}
	const token = form.get('token');
	if (typeof token !== 'string' || token.length === 0) {
		return new Response(null, { status: 200, headers: NO_STORE });
	}

	try {
		const revoked = await revokeToken(event.locals.db, token);
		if (revoked) {
			await auditBestEffort(event.locals.db, {
				teamId: revoked.teamId,
				actorId: revoked.userId,
				action: 'oauth.token_revoked',
				resourceType: 'oauth_token',
				metadata: { clientId: revoked.clientId, kind: revoked.kind },
				ipAddress: auditClientAddress(event),
			});
		}
	} catch (err) {
		// Never leak failures to the caller (RFC 7009 §2.2 always returns 200).
		logger.error('oauth.revoke_failed', {
			error: err instanceof Error ? err.message : String(err),
		});
	}

	return new Response(null, { status: 200, headers: NO_STORE });
};
