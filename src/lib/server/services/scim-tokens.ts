import { createHmac, randomBytes } from 'crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { scimTokens } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { shouldRecordLastUsed } from '#lib/server/auth/throttle-last-used.ts';

/**
 * Per-team SCIM provisioning tokens (E2.3).
 *
 * Mirrors the API-key scheme: the raw token (`scim_<64 hex>`) is returned once at
 * creation, only its HMAC-SHA256 hash is persisted, and revocation is a soft
 * `revoked_at` stamp. A token authenticates an IdP's SCIM client for exactly one
 * team.
 */
const TOKEN_PREFIX = 'scim_';

function hashToken(rawToken: string): string {
	return createHmac('sha256', config.scimTokenSecret).update(rawToken).digest('hex');
}

export interface CreatedScimToken {
	/** Full raw token — shown ONCE, never retrievable again. */
	token: string;
	id: string;
	name: string;
	tokenPrefix: string;
}

export interface ScimTokenSummary {
	id: string;
	name: string;
	tokenPrefix: string;
	lastUsedAt: Date | null;
	createdAt: Date;
}

export interface ValidatedScimToken {
	id: string;
	teamId: string;
}

/**
 * Creates a SCIM token for a team. Returns the raw token (shown once).
 * A3-L-5: `createdById` records the issuing admin so off-boarding can find +
 * rotate the tokens a departing admin created (the token itself is team-scoped
 * and is NOT revoked by suspending its creator — rotate it on off-board).
 */
export async function createScimToken(
	db: Db,
	teamId: string,
	name: string,
	createdById: string | null = null
): Promise<CreatedScimToken> {
	const raw = TOKEN_PREFIX + randomBytes(32).toString('hex');
	const tokenHash = hashToken(raw);
	const tokenPrefix = raw.slice(0, 10);
	const row = firstRowOrThrow(
		await db
			.insert(scimTokens)
			.values({
				teamId,
				name: name.trim() || 'SCIM token',
				tokenHash,
				tokenPrefix,
				createdById,
			})
			.returning({ id: scimTokens.id, name: scimTokens.name }),
		'createScimToken'
	);
	return { token: raw, id: row.id, name: row.name, tokenPrefix };
}

/** Lists a team's active (non-revoked) tokens, metadata only. */
export async function listScimTokens(db: Db, teamId: string): Promise<ScimTokenSummary[]> {
	return db
		.select({
			id: scimTokens.id,
			name: scimTokens.name,
			tokenPrefix: scimTokens.tokenPrefix,
			lastUsedAt: scimTokens.lastUsedAt,
			createdAt: scimTokens.createdAt,
		})
		.from(scimTokens)
		.where(and(eq(scimTokens.teamId, teamId), isNull(scimTokens.revokedAt)))
		.orderBy(desc(scimTokens.createdAt));
}

/** Soft-revokes a token (team-scoped). Returns true if a row was revoked. */
export async function revokeScimToken(db: Db, teamId: string, id: string): Promise<boolean> {
	const revoked = await db
		.update(scimTokens)
		.set({ revokedAt: new Date() })
		.where(
			and(eq(scimTokens.id, id), eq(scimTokens.teamId, teamId), isNull(scimTokens.revokedAt))
		)
		.returning({ id: scimTokens.id });
	return revoked.length > 0;
}

/**
 * Validates a raw bearer token. Returns `{ id, teamId }` for an active token or
 * null. Updates `last_used_at` (throttled). Internal auth-flow use only.
 */
export async function validateScimToken(
	db: Db,
	rawToken: string
): Promise<ValidatedScimToken | null> {
	if (!rawToken.startsWith(TOKEN_PREFIX)) return null;
	const tokenHash = hashToken(rawToken);
	const [row] = await db
		.select({ id: scimTokens.id, teamId: scimTokens.teamId })
		.from(scimTokens)
		.where(and(eq(scimTokens.tokenHash, tokenHash), isNull(scimTokens.revokedAt)))
		.limit(1);
	if (!row) return null;

	if (shouldRecordLastUsed(`scim:${row.id}`, Date.now())) {
		void db
			.update(scimTokens)
			.set({ lastUsedAt: new Date() })
			.where(eq(scimTokens.id, row.id))
			.catch((err) =>
				logger.warn('Failed to update SCIM token lastUsedAt', { error: String(err) })
			);
	}

	return { id: row.id, teamId: row.teamId };
}
