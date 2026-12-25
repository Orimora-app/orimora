import { createHmac, randomBytes } from 'crypto';
import { and, eq, isNull, inArray } from 'drizzle-orm';
import { apiKeys, users, type ApiKeyScope, API_KEY_SCOPES } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { config } from '#lib/server/config.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { apiKeyRepository } from '#lib/server/repositories/apiKeyRepository.ts';
import {
	shouldRecordLastUsed,
	__resetLastUsedThrottleForTests,
} from '#lib/server/auth/throttle-last-used.ts';
/** Token format: "kb_<64 hex chars>" */
const TOKEN_PREFIX = 'kb_';
const DEFAULT_SCOPES: ApiKeyScope[] = ['read', 'write'];

function hashToken(rawToken: string, secret: string = config.apiKeySecret): string {
	return createHmac('sha256', secret).update(rawToken).digest('hex');
}

/**
 * Candidate key-hashes for a raw token: the current secret, plus the previous
 * secret during a rotation window (E5.2, `API_KEY_SECRET_PREVIOUS`).
 */
function candidateHashes(rawToken: string): string[] {
	const hashes = [hashToken(rawToken)];
	if (config.apiKeySecretPrevious) hashes.push(hashToken(rawToken, config.apiKeySecretPrevious));
	return hashes;
}

/** Validates that all provided scope values are known. */
export function validateScopes(scopes: string[]): scopes is ApiKeyScope[] {
	return scopes.every((s) => (API_KEY_SCOPES as readonly string[]).includes(s));
}

export interface CreatedApiKey {
	/** Full raw token – shown ONCE, never retrievable again */
	token: string;
	id: string;
	name: string;
	keyPrefix: string;
	scopes: ApiKeyScope[];
}

/**
 * Creates a new API key for a user.
 * Returns the raw token (shown once) and persists only the hash.
 */
export async function createApiKey(
	db: Db,
	userId: string,
	teamId: string,
	name: string,
	scopes: ApiKeyScope[] = DEFAULT_SCOPES,
	/**
	 * Optional hardening for purpose-built keys (e.g. folder shares):
	 * `restrictedMode` + `publishedOnly`. Defaults preserve normal key behaviour.
	 */
	options: { restrictedMode?: boolean; publishedOnly?: boolean } = {}
): Promise<CreatedApiKey> {
	const raw = TOKEN_PREFIX + randomBytes(32).toString('hex');
	const keyHash = hashToken(raw);
	const keyPrefix = raw.slice(0, 10);

	const key = firstRowOrThrow(
		await apiKeyRepository
			.insert(db, {
				userId,
				teamId,
				name,
				keyHash,
				keyPrefix,
				scopes,
				restrictedMode: options.restrictedMode ?? false,
				publishedOnly: options.publishedOnly ?? false,
			})
			.returning({ id: apiKeys.id }),
		'createApiKey'
	);

	return { token: raw, id: key.id, name, keyPrefix, scopes };
}

/**
 * Mints a fresh raw token for an existing key (E7 ownership transfer, opt-in
 * Variante B). Invalidates the old token by replacing keyHash/keyPrefix; identity,
 * scopes and access map are untouched. Team-scoped. Returns the new raw token
 * (shown once) or null if the key does not exist in the team. The caller runs
 * this inside the accept transaction so a rotation failure rolls the whole
 * handover back.
 */
export async function rotateApiKeyToken(
	db: Db,
	keyId: string,
	teamId: string
): Promise<string | null> {
	const raw = TOKEN_PREFIX + randomBytes(32).toString('hex');
	const updated = await apiKeyRepository
		.updateWhere(db, and(eq(apiKeys.id, keyId), eq(apiKeys.teamId, teamId)), {
			keyHash: hashToken(raw),
			keyPrefix: raw.slice(0, 10),
		})
		.returning({ id: apiKeys.id });
	return updated.length > 0 ? raw : null;
}

export interface ApiKeyRow {
	id: string;
	name: string;
	keyPrefix: string;
	scopes: ApiKeyScope[];
	createdAt: Date;
	lastUsedAt: Date | null;
	/** Limited to the collections it was given, instead of all its owner reaches. */
	restrictedMode: boolean;
	/**
	 * A folder-share token (`publishedOnly`): created and scoped by its share, so
	 * it can be revoked from the key list but its reach is not edited there.
	 */
	isShareToken: boolean;
}

/**
 * Lists all active (non-revoked) API keys for a user.
 */
export async function listApiKeys(db: Db, userId: string, teamId: string): Promise<ApiKeyRow[]> {
	return db
		.select({
			id: apiKeys.id,
			name: apiKeys.name,
			keyPrefix: apiKeys.keyPrefix,
			scopes: apiKeys.scopes,
			createdAt: apiKeys.createdAt,
			lastUsedAt: apiKeys.lastUsedAt,
			restrictedMode: apiKeys.restrictedMode,
			isShareToken: apiKeys.publishedOnly,
		})
		.from(apiKeys)
		.where(
			and(eq(apiKeys.userId, userId), eq(apiKeys.teamId, teamId), isNull(apiKeys.revokedAt))
		);
}

/**
 * Revokes an API key. Only the owning user (or admin) may revoke.
 */
export async function revokeApiKey(
	db: Db,
	id: string,
	userId: string,
	teamId: string
): Promise<boolean> {
	const result = await apiKeyRepository
		.updateWhere(
			db,
			and(eq(apiKeys.id, id), eq(apiKeys.userId, userId), eq(apiKeys.teamId, teamId)),
			{ revokedAt: new Date() }
		)
		.returning({ id: apiKeys.id });
	return result.length > 0;
}

/**
 * Flips an API key's restrictedMode (team-wide vs per-collection data access).
 * Scoped to the owning user so a caller can only change their own keys. Returns
 * false when no matching key exists. The audit trail (transport-level: actor IP)
 * stays in the route; this owns only the DB write.
 */
export async function setApiKeyRestrictedMode(
	db: Db,
	keyId: string,
	userId: string,
	restrictedMode: boolean
): Promise<boolean> {
	const result = await apiKeyRepository
		.updateWhere(db, and(eq(apiKeys.id, keyId), eq(apiKeys.userId, userId)), { restrictedMode })
		.returning({ id: apiKeys.id });
	return result.length > 0;
}

export interface ValidatedApiKey {
	/** The api_keys row ID; for an MCP OAuth access token, the token row ID. */
	id: string;
	/**
	 * Set only for an MCP OAuth access token: the client it was issued to. The
	 * token row ID changes with every refresh, the client does not.
	 */
	oauthClientId?: string;
	userId: string;
	teamId: string;
	scopes: readonly ApiKeyScope[];
	/** When true, only explicitly listed collections/documents are accessible */
	restrictedMode: boolean;
	/** When true, read endpoints expose only published documents (folder-share T1). */
	publishedOnly: boolean;
}

/**
 * In-memory throttle for `lastUsedAt` updates. Closes F-01-015 (P2 Performance).
 *
 * Pre-fix every authenticated API request triggered an `UPDATE api_keys SET
 * lastUsedAt = NOW()`. A polling MCP client (heartbeat every 30 s) generates
 * 120 writes / hour / key; at 100 active clients that is 12k writes / hour
 * for a column that nobody looks at more often than once a minute. Each write
 * is a WAL append plus a row-level lock — measurable hot-spot once the table
 * grows past a few thousand rows or runs on a shared DB.
 *
 * Throttle: per key, at most one `lastUsedAt` write per
 * `LAST_USED_AT_THROTTLE_MS` (60 s). For our use-case "approximate
 * last-used time" the loss of sub-minute resolution is irrelevant —
 * key-rotation UX and audit queries operate on the order of hours / days.
 *
 * The map is process-local; on a multi-instance deploy each instance
 * throttles independently, which is the desired behaviour (no cross-instance
 * coordination needed). API keys are operator-scoped (no user-input vector),
 * map size = number of recently-used keys, which is naturally bounded by
 * the customer footprint.
 *
 * The throttle itself now lives in `auth/throttle-last-used.ts` (shared with the
 * OAuth access-token validator); here we just namespace the key.
 */
function shouldRecordLastUsedAt(keyId: string, now: number): boolean {
	return shouldRecordLastUsed(`apikey:${keyId}`, now);
}

/** Exposed for tests only — never call from production code. */
export function __resetApiKeyThrottleForTests(): void {
	__resetLastUsedThrottleForTests();
}

/**
 * Validates a raw Bearer token. Updates lastUsedAt on success (throttled,
 * see F-01-015 above). Returns null if token is invalid or revoked.
 */
export async function validateApiKey(db: Db, rawToken: string): Promise<ValidatedApiKey | null> {
	if (!rawToken.startsWith(TOKEN_PREFIX)) return null;

	// E5.2 — accept the current secret, or the previous one during a rotation
	// window. `inArray` over 1–2 hashes keeps it a single indexed lookup.
	const keyHashes = candidateHashes(rawToken);

	const [row] = await db
		.select({
			id: apiKeys.id,
			userId: apiKeys.userId,
			teamId: apiKeys.teamId,
			scopes: apiKeys.scopes,
			restrictedMode: apiKeys.restrictedMode,
			publishedOnly: apiKeys.publishedOnly,
			suspendedAt: users.suspendedAt,
		})
		.from(apiKeys)
		.innerJoin(users, eq(users.id, apiKeys.userId))
		.where(and(inArray(apiKeys.keyHash, keyHashes), isNull(apiKeys.revokedAt)))
		.limit(1);

	if (!row) return null;
	// A3-H-4: a suspended/deprovisioned owner's keys stop working immediately,
	// mirroring the cookie-session suspendedAt check in hooks.server.ts.
	if (row.suspendedAt) return null;

	if (shouldRecordLastUsedAt(row.id, Date.now())) {
		void apiKeyRepository
			.updateWhere(db, eq(apiKeys.id, row.id), { lastUsedAt: new Date() })
			.catch((err) =>
				logger.warn('Failed to update API key lastUsedAt', { error: String(err) })
			);
	}

	return {
		id: row.id,
		userId: row.userId,
		teamId: row.teamId,
		scopes: row.scopes,
		restrictedMode: row.restrictedMode,
		publishedOnly: row.publishedOnly,
	};
}

/** Checks whether the validated key has a required scope. */
export function hasScope(key: ValidatedApiKey, required: ApiKeyScope): boolean {
	return key.scopes.includes(required);
}
