import type { DbOrTx } from '#lib/server/db/index.ts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
	oauthAccessTokens,
	oauthRefreshTokens,
	oauthAuthorizationCodes,
} from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import {
	generateAccessToken,
	generateRefreshToken,
	hashOAuthSecret,
	verifyPkceS256,
} from './crypto';
import { recordConsent } from './authorize';

/**
 * Token endpoint (RFC 6749 §4.1.3 + §6) — service layer.
 *
 * Two grants: `authorization_code` (with mandatory PKCE) and `refresh_token`
 * (with rotation + reuse-detection). The authorization code is claimed
 * ATOMICALLY (UPDATE … WHERE used_at IS NULL) before any field validation, so a
 * replay or a PKCE brute-force gets exactly one shot per code. Refresh rotation
 * marks the old token revoked and links it to its successor; presenting an
 * already-revoked refresh token trips reuse-detection and nukes the whole
 * (user, client) token family.
 */

export type TokenErrorCode =
	| 'invalid_request'
	| 'invalid_grant'
	| 'unsupported_grant_type'
	| 'invalid_client'
	| 'invalid_scope';

export class TokenError extends Error {
	constructor(
		public readonly code: TokenErrorCode,
		message: string,
		public readonly context?: {
			userId?: string;
			teamId?: string;
			clientId?: string;
			reuse?: boolean;
		}
	) {
		super(message);
		this.name = 'TokenError';
	}
}

export interface TokenResult {
	accessToken: string;
	refreshToken: string;
	scope: string;
	expiresIn: number;
	userId: string;
	teamId: string;
	clientId: string;
}

/** Insert a fresh access + refresh token pair. Returns raw tokens + refresh id. */
async function issueTokenPair(
	db: DbOrTx,
	params: { clientId: string; userId: string; teamId: string; scope: string }
): Promise<{
	accessToken: string;
	refreshToken: string;
	refreshTokenId: string;
	expiresIn: number;
}> {
	const { token: accessToken, prefix } = generateAccessToken();
	const refreshToken = generateRefreshToken();
	const expiresIn = config.oauth.accessTokenTtlSeconds;

	await db.insert(oauthAccessTokens).values({
		tokenHash: hashOAuthSecret(accessToken),
		tokenPrefix: prefix,
		clientId: params.clientId,
		userId: params.userId,
		teamId: params.teamId,
		scope: params.scope,
		audience: 'mcp',
		expiresAt: new Date(Date.now() + expiresIn * 1000),
	});
	const [rt] = await db
		.insert(oauthRefreshTokens)
		.values({
			tokenHash: hashOAuthSecret(refreshToken),
			clientId: params.clientId,
			userId: params.userId,
			teamId: params.teamId,
			scope: params.scope,
			expiresAt: new Date(Date.now() + config.oauth.refreshTokenTtlSeconds * 1000),
		})
		.returning({ id: oauthRefreshTokens.id });

	return { accessToken, refreshToken, refreshTokenId: rt!.id, expiresIn };
}

/** Revoke every non-revoked access + refresh token for a (user, client) pair. */
export async function revokeAllForUserClient(
	db: DbOrTx,
	userId: string,
	clientId: string
): Promise<void> {
	const now = new Date();
	await db
		.update(oauthAccessTokens)
		.set({ revokedAt: now })
		.where(
			and(
				eq(oauthAccessTokens.userId, userId),
				eq(oauthAccessTokens.clientId, clientId),
				isNull(oauthAccessTokens.revokedAt)
			)
		);
	await db
		.update(oauthRefreshTokens)
		.set({ revokedAt: now })
		.where(
			and(
				eq(oauthRefreshTokens.userId, userId),
				eq(oauthRefreshTokens.clientId, clientId),
				isNull(oauthRefreshTokens.revokedAt)
			)
		);
}

/**
 * TD-4: revoke only the rotation chain descended from `tokenId` (the token itself
 * + every successor via `replaced_by_token_id`). Reuse-detection uses this so a
 * replayed stale refresh token kills only ITS family, not every other legitimate
 * session on the same (user, client) — e.g. a second device/connector stays
 * connected. Access tokens are short-lived (≤ accessTokenTtlSeconds) and expire on
 * their own; per RFC-6819 reuse-detection revokes the refresh family, and our
 * access tokens carry no chain link to scope by.
 */
async function revokeRefreshTokenChain(db: DbOrTx, tokenId: string): Promise<void> {
	await db.execute(sql`
		WITH RECURSIVE chain AS (
			SELECT id, replaced_by_token_id
			FROM oauth_refresh_tokens
			WHERE id = ${tokenId}
			UNION ALL
			SELECT t.id, t.replaced_by_token_id
			FROM oauth_refresh_tokens t
			JOIN chain c ON t.id = c.replaced_by_token_id
		)
		UPDATE oauth_refresh_tokens
		SET revoked_at = now()
		WHERE id IN (SELECT id FROM chain) AND revoked_at IS NULL
	`);
}

/** `grant_type=authorization_code` with PKCE. */
export async function grantAuthorizationCode(
	db: DbOrTx,
	params: {
		code: string | null;
		redirectUri: string | null;
		clientId: string | null;
		codeVerifier: string | null;
	}
): Promise<TokenResult> {
	if (!params.code || !params.clientId || !params.codeVerifier || !params.redirectUri) {
		throw new TokenError(
			'invalid_request',
			'code, client_id, redirect_uri and code_verifier are required'
		);
	}

	// Atomic single-use claim FIRST, committed independently of the token-issuance
	// transaction. This persists even if the subsequent PKCE/field validation
	// fails, so a code gets exactly one redemption attempt (no rollback-and-retry).
	const [code] = await db
		.update(oauthAuthorizationCodes)
		.set({ usedAt: new Date() })
		.where(
			and(
				eq(oauthAuthorizationCodes.codeHash, hashOAuthSecret(params.code)),
				isNull(oauthAuthorizationCodes.usedAt)
			)
		)
		.returning();
	if (!code) throw new TokenError('invalid_grant', 'authorization code invalid or already used');

	const ctx = { userId: code.userId, teamId: code.teamId, clientId: code.clientId };
	if (code.expiresAt.getTime() < Date.now()) {
		throw new TokenError('invalid_grant', 'authorization code expired', ctx);
	}
	if (code.clientId !== params.clientId) {
		throw new TokenError('invalid_grant', 'client_id mismatch', ctx);
	}
	if (code.redirectUri !== params.redirectUri) {
		throw new TokenError('invalid_grant', 'redirect_uri mismatch', ctx);
	}
	if (!verifyPkceS256(params.codeVerifier, code.codeChallenge)) {
		throw new TokenError('invalid_grant', 'PKCE verification failed', ctx);
	}

	// Issue the token pair + consent atomically.
	const issued = await db.transaction(async (tx) => {
		const pair = await issueTokenPair(tx, {
			clientId: code.clientId,
			userId: code.userId,
			teamId: code.teamId,
			scope: code.scope,
		});
		// Authorizing implies consent — record it so future authorize skips the prompt.
		await recordConsent(tx, code.userId, code.clientId, code.scope);
		return pair;
	});

	return {
		accessToken: issued.accessToken,
		refreshToken: issued.refreshToken,
		scope: code.scope,
		expiresIn: issued.expiresIn,
		userId: code.userId,
		teamId: code.teamId,
		clientId: code.clientId,
	};
}

/** `grant_type=refresh_token` with rotation + reuse-detection. */
export async function grantRefreshToken(
	db: DbOrTx,
	params: { refreshToken: string | null; clientId: string | null }
): Promise<TokenResult> {
	if (!params.refreshToken || !params.clientId) {
		throw new TokenError('invalid_request', 'refresh_token and client_id are required');
	}

	const [rt] = await db
		.select()
		.from(oauthRefreshTokens)
		.where(eq(oauthRefreshTokens.tokenHash, hashOAuthSecret(params.refreshToken)))
		.limit(1);
	if (!rt) throw new TokenError('invalid_grant', 'unknown refresh token');

	const ctx = { userId: rt.userId, teamId: rt.teamId, clientId: rt.clientId };
	if (rt.clientId !== params.clientId) {
		throw new TokenError('invalid_grant', 'client_id mismatch', ctx);
	}

	// Reuse-detection: a revoked refresh token presented again means the chain was
	// rotated (or revoked) and this is a stolen/old copy. Revoke just THIS rotation
	// chain (TD-4) — committed BEFORE we throw (must not roll back) — so the
	// compromised lineage is dead and its client must re-authorize, without
	// collateral-revoking other legitimate sessions on the same (user, client).
	if (rt.revokedAt) {
		await revokeRefreshTokenChain(db, rt.id);
		throw new TokenError('invalid_grant', 'refresh token reuse detected', {
			...ctx,
			reuse: true,
		});
	}
	if (rt.expiresAt.getTime() < Date.now()) {
		throw new TokenError('invalid_grant', 'refresh token expired', ctx);
	}

	// Rotate + issue atomically. The rotation claim (revoked_at IS NULL guard)
	// prevents a concurrent double-rotation of the same token.
	const issued = await db.transaction(async (tx) => {
		const claimed = await tx
			.update(oauthRefreshTokens)
			.set({ revokedAt: new Date() })
			.where(and(eq(oauthRefreshTokens.id, rt.id), isNull(oauthRefreshTokens.revokedAt)))
			.returning({ id: oauthRefreshTokens.id });
		if (claimed.length === 0) {
			throw new TokenError('invalid_grant', 'refresh token already rotated', ctx);
		}
		const pair = await issueTokenPair(tx, {
			clientId: rt.clientId,
			userId: rt.userId,
			teamId: rt.teamId,
			scope: rt.scope,
		});
		await tx
			.update(oauthRefreshTokens)
			.set({ replacedByTokenId: pair.refreshTokenId })
			.where(eq(oauthRefreshTokens.id, rt.id));
		return pair;
	});

	return {
		accessToken: issued.accessToken,
		refreshToken: issued.refreshToken,
		scope: rt.scope,
		expiresIn: issued.expiresIn,
		userId: rt.userId,
		teamId: rt.teamId,
		clientId: rt.clientId,
	};
}

/**
 * RFC 7009 revocation. Tries the token as an access token, then a refresh
 * token. Always idempotent; returns which kind was revoked (for audit) or null
 * when nothing matched (still a 200 per spec).
 */
export async function revokeToken(
	db: DbOrTx,
	rawToken: string
): Promise<{
	kind: 'access' | 'refresh';
	userId: string;
	teamId: string;
	clientId: string;
} | null> {
	const hash = hashOAuthSecret(rawToken);

	const [at] = await db
		.update(oauthAccessTokens)
		.set({ revokedAt: new Date() })
		.where(and(eq(oauthAccessTokens.tokenHash, hash), isNull(oauthAccessTokens.revokedAt)))
		.returning({
			userId: oauthAccessTokens.userId,
			teamId: oauthAccessTokens.teamId,
			clientId: oauthAccessTokens.clientId,
		});
	if (at) return { kind: 'access', ...at };

	const [rt] = await db
		.update(oauthRefreshTokens)
		.set({ revokedAt: new Date() })
		.where(and(eq(oauthRefreshTokens.tokenHash, hash), isNull(oauthRefreshTokens.revokedAt)))
		.returning({
			userId: oauthRefreshTokens.userId,
			teamId: oauthRefreshTokens.teamId,
			clientId: oauthRefreshTokens.clientId,
		});
	if (rt) return { kind: 'refresh', ...rt };

	return null;
}
