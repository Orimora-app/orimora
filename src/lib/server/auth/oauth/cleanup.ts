import type { DbOrTx } from '#lib/server/db/index.ts';
import { lt } from 'drizzle-orm';
import {
	oauthAuthorizationCodes,
	oauthAccessTokens,
	oauthRefreshTokens,
} from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * Purge stale OAuth records. Retention is generous on refresh tokens because a
 * ROTATED (revoked) refresh token must stay queryable long enough to power
 * reuse-detection — so we keep refresh rows until 30 days past their natural
 * expiry (≈60 days after issuance). Auth codes are single-use + 60s-lived, so a
 * 1-day grace is plenty; access tokens are kept 7 days past expiry for audit.
 */
const AUTH_CODE_RETENTION_MS = 24 * 60 * 60 * 1000; // 1 day past expiry
const ACCESS_TOKEN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days past expiry
const REFRESH_TOKEN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days past expiry

export interface OAuthCleanupResult {
	authCodes: number;
	accessTokens: number;
	refreshTokens: number;
}

export async function purgeExpiredOAuthRecords(db: DbOrTx): Promise<OAuthCleanupResult> {
	const now = Date.now();

	const codes = await db
		.delete(oauthAuthorizationCodes)
		.where(lt(oauthAuthorizationCodes.expiresAt, new Date(now - AUTH_CODE_RETENTION_MS)))
		.returning({ id: oauthAuthorizationCodes.id });

	const access = await db
		.delete(oauthAccessTokens)
		.where(lt(oauthAccessTokens.expiresAt, new Date(now - ACCESS_TOKEN_RETENTION_MS)))
		.returning({ id: oauthAccessTokens.id });

	const refresh = await db
		.delete(oauthRefreshTokens)
		.where(lt(oauthRefreshTokens.expiresAt, new Date(now - REFRESH_TOKEN_RETENTION_MS)))
		.returning({ id: oauthRefreshTokens.id });

	const result: OAuthCleanupResult = {
		authCodes: codes.length,
		accessTokens: access.length,
		refreshTokens: refresh.length,
	};
	if (result.authCodes + result.accessTokens + result.refreshTokens > 0) {
		logger.info('oauth.cleanup_completed', { ...result });
	}
	return result;
}
