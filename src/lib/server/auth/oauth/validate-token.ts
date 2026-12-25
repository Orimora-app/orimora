import type { DbOrTx } from '#lib/server/db/index.ts';
import { eq } from 'drizzle-orm';
import { oauthAccessTokens, users } from '#lib/server/db/schema/index.ts';
import type { ValidatedApiKey } from '#lib/server/services/api-keys.ts';
import { logger } from '#lib/server/logger.ts';
import { hashOAuthSecret, oauthScopesToApiScopes, ACCESS_TOKEN_PREFIX } from './crypto';
import { shouldRecordLastUsed } from '../throttle-last-used';

/**
 * Validate an MCP OAuth access token (`mcp_…`) and return the SAME shape as
 * `validateApiKey`, so the MCP endpoint can treat both auth paths uniformly.
 *
 * Checks: hash match, not revoked, not expired, audience pinned to `mcp`
 * (confused-deputy guard). OAuth tokens are not restricted-mode (no per-token
 * collection/document allowlist in phase 1) — they see everything in the team,
 * gated only by scope (mcp:read → read, mcp:write → read+write). `id` is the
 * token row id, used as the rate-limit bucket so devices don't throttle each
 * other; `oauthClientId` names the client for the audit trail.
 */
export async function validateOAuthAccessToken(
	db: DbOrTx,
	rawToken: string
): Promise<ValidatedApiKey | null> {
	if (!rawToken.startsWith(ACCESS_TOKEN_PREFIX)) return null;

	const [row] = await db
		.select({
			id: oauthAccessTokens.id,
			clientId: oauthAccessTokens.clientId,
			userId: oauthAccessTokens.userId,
			teamId: oauthAccessTokens.teamId,
			scope: oauthAccessTokens.scope,
			audience: oauthAccessTokens.audience,
			expiresAt: oauthAccessTokens.expiresAt,
			revokedAt: oauthAccessTokens.revokedAt,
			suspendedAt: users.suspendedAt,
		})
		.from(oauthAccessTokens)
		.innerJoin(users, eq(users.id, oauthAccessTokens.userId))
		.where(eq(oauthAccessTokens.tokenHash, hashOAuthSecret(rawToken)))
		.limit(1);

	if (!row) return null;
	if (row.revokedAt) return null;
	if (row.expiresAt.getTime() < Date.now()) return null;
	if (row.audience !== 'mcp') return null;
	// A3-H-4: a suspended/deprovisioned owner's MCP tokens stop working
	// immediately, mirroring the cookie-session suspendedAt check.
	if (row.suspendedAt) return null;

	if (shouldRecordLastUsed(`oauth:${row.id}`, Date.now())) {
		void db
			.update(oauthAccessTokens)
			.set({ lastUsedAt: new Date() })
			.where(eq(oauthAccessTokens.id, row.id))
			.catch((err) =>
				logger.warn('Failed to update OAuth token lastUsedAt', { error: String(err) })
			);
	}

	return {
		id: row.id,
		oauthClientId: row.clientId,
		userId: row.userId,
		teamId: row.teamId,
		scopes: oauthScopesToApiScopes(row.scope),
		restrictedMode: false,
		publishedOnly: false,
	};
}
