/**
 * Per-collection / per-document access resolution for API keys.
 *
 * When an API key has restrictedMode = true, only collections and documents
 * explicitly listed in api_key_collection_scopes / api_key_document_overrides
 * are accessible. When restrictedMode = false the key sees everything in the team.
 */
import { eq, and } from 'drizzle-orm';
import {
	apiKeys,
	apiKeyCollectionScopes,
	apiKeyDocumentOverrides,
	documents,
	type ApiKeyAccessLevel,
} from '#lib/server/db/schema/index.ts';
import type { ValidatedApiKey } from './api-keys';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';

/**
 * In-memory cache of collection scopes for a single API key.
 * Load once per request lifecycle via loadAccessMap, then query in O(1).
 */
export interface AccessMap {
	restrictedMode: boolean;
	apiKeyId: string;
	collections: Map<string, ApiKeyAccessLevel>;
	documents: Map<string, ApiKeyAccessLevel>;
}

/**
 * Loads the full access map for an API key in two queries.
 * Designed to be called once per request/MCP session and reused.
 */
export async function loadAccessMap(db: Db, key: ValidatedApiKey): Promise<AccessMap> {
	if (!key.restrictedMode) {
		return {
			restrictedMode: false,
			apiKeyId: key.id,
			collections: new Map(),
			documents: new Map(),
		};
	}

	const [collScopes, docOverrides] = await Promise.all([
		db
			.select({
				collectionId: apiKeyCollectionScopes.collectionId,
				access: apiKeyCollectionScopes.access,
			})
			.from(apiKeyCollectionScopes)
			.where(eq(apiKeyCollectionScopes.apiKeyId, key.id)),
		db
			.select({
				documentId: apiKeyDocumentOverrides.documentId,
				access: apiKeyDocumentOverrides.access,
			})
			.from(apiKeyDocumentOverrides)
			.where(eq(apiKeyDocumentOverrides.apiKeyId, key.id)),
	]);

	const collections = new Map<string, ApiKeyAccessLevel>();
	for (const row of collScopes) {
		collections.set(row.collectionId, row.access);
	}

	const docMap = new Map<string, ApiKeyAccessLevel>();
	for (const row of docOverrides) {
		docMap.set(row.documentId, row.access);
	}

	return { restrictedMode: true, apiKeyId: key.id, collections, documents: docMap };
}

/**
 * Resolves the effective access level for a collection.
 * - unrestricted key → 'read_write'
 * - restricted key with explicit scope → that scope
 * - restricted key without scope → 'none'
 */
export function resolveCollectionAccess(map: AccessMap, collectionId: string): ApiKeyAccessLevel {
	if (!map.restrictedMode) return 'read_write';
	return map.collections.get(collectionId) ?? 'none';
}

/**
 * Resolves the effective access level for a document.
 * Priority: document override > parent collection scope > 'none' (restricted) / 'read_write' (unrestricted).
 */
export function resolveDocumentAccess(
	map: AccessMap,
	documentId: string,
	collectionId: string | null
): ApiKeyAccessLevel {
	if (!map.restrictedMode) return 'read_write';

	const docOverride = map.documents.get(documentId);
	if (docOverride !== undefined) return docOverride;

	if (collectionId) {
		return map.collections.get(collectionId) ?? 'none';
	}

	return 'none';
}

/**
 * Returns all collection IDs the key can at least read.
 * For unrestricted keys returns null (meaning "all").
 */
export function listAccessibleCollectionIds(map: AccessMap): string[] | null {
	if (!map.restrictedMode) return null;

	const ids: string[] = [];
	for (const [id, access] of map.collections) {
		if (access !== 'none') ids.push(id);
	}
	return ids;
}

/**
 * Returns all collection IDs the key can write to.
 * For unrestricted keys returns null (meaning "all").
 */
export function listWritableCollectionIds(map: AccessMap): string[] | null {
	if (!map.restrictedMode) return null;

	const ids: string[] = [];
	for (const [id, access] of map.collections) {
		if (access === 'read_write') ids.push(id);
	}
	return ids;
}

/** Checks if an access level permits reading. */
export function canRead(level: ApiKeyAccessLevel): boolean {
	return level === 'read' || level === 'read_write';
}

/** Checks if an access level permits writing. */
export function canWrite(level: ApiKeyAccessLevel): boolean {
	return level === 'read_write';
}

/**
 * Filters an array of items (documents, collections, etc.) to only those
 * accessible by the API key. Generic to work with any shape that has an `id`.
 */
export function filterCollections<T extends { id: string }>(map: AccessMap, items: T[]): T[] {
	if (!map.restrictedMode) return items;
	return items.filter((item) => canRead(resolveCollectionAccess(map, item.id)));
}

/**
 * Filters documents based on the access map.
 * Each document must have at minimum an `id` and a `collectionId`.
 */
export function filterDocuments<T extends { id: string; collectionId: string | null }>(
	map: AccessMap,
	docs: T[]
): T[] {
	if (!map.restrictedMode) return docs;
	return docs.filter((doc) => canRead(resolveDocumentAccess(map, doc.id, doc.collectionId)));
}

// ── CRUD for managing scopes ────────────────────────────────────────────────

/**
 * F-06-003: verifies that the given API key belongs to the given team before
 * any mutation.  Returns the key row on success, null if not found/wrong team.
 *
 * All scope/override mutations below call this first so that even future
 * callers that skip the route-level ownership check cannot cause cross-team
 * IDOR by passing an arbitrary `apiKeyId`.
 */
async function assertApiKeyBelongsToTeam(
	db: Db,
	apiKeyId: string,
	teamId: string
): Promise<{ id: string } | null> {
	const [row] = await db
		.select({ id: apiKeys.id })
		.from(apiKeys)
		.where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.teamId, teamId)))
		.limit(1);
	return row ?? null;
}

/**
 * Upserts collection scopes for an API key.
 * Pass the complete desired set — existing scopes not in the array are removed.
 * Throws if the key does not belong to `teamId` (F-06-003 Defense-in-Depth).
 */
export async function setCollectionScopes(
	db: Db,
	apiKeyId: string,
	teamId: string,
	scopes: Array<{ collectionId: string; access: ApiKeyAccessLevel }>
): Promise<void> {
	const key = await assertApiKeyBelongsToTeam(db, apiKeyId, teamId);
	if (!key) throw new Error(`API key ${apiKeyId} not found in team ${teamId}`);

	await db.transaction(async (tx) => {
		await tx
			.delete(apiKeyCollectionScopes)
			.where(eq(apiKeyCollectionScopes.apiKeyId, apiKeyId));

		if (scopes.length === 0) return;

		await tx.insert(apiKeyCollectionScopes).values(
			scopes.map((s) => ({
				apiKeyId,
				collectionId: s.collectionId,
				access: s.access,
			}))
		);
	});
}

/** Returns the current collection scopes for an API key. */
export async function getCollectionScopes(
	db: Db,
	apiKeyId: string
): Promise<Array<{ collectionId: string; access: ApiKeyAccessLevel }>> {
	return db
		.select({
			collectionId: apiKeyCollectionScopes.collectionId,
			access: apiKeyCollectionScopes.access,
		})
		.from(apiKeyCollectionScopes)
		.where(eq(apiKeyCollectionScopes.apiKeyId, apiKeyId));
}

/**
 * Upserts a single document override.
 * Throws if the key does not belong to `teamId` (F-06-003 Defense-in-Depth).
 */
export async function setDocumentOverride(
	db: Db,
	apiKeyId: string,
	teamId: string,
	documentId: string,
	access: ApiKeyAccessLevel
): Promise<void> {
	const key = await assertApiKeyBelongsToTeam(db, apiKeyId, teamId);
	if (!key) throw new Error(`API key ${apiKeyId} not found in team ${teamId}`);

	await db
		.insert(apiKeyDocumentOverrides)
		.values({ apiKeyId, documentId, access })
		.onConflictDoUpdate({
			target: [apiKeyDocumentOverrides.apiKeyId, apiKeyDocumentOverrides.documentId],
			set: { access },
		});
}

/**
 * Removes a single document override.
 * Validates both the API key and the document belong to `teamId` (F-06-012).
 */
export async function removeDocumentOverride(
	db: Db,
	apiKeyId: string,
	teamId: string,
	documentId: string
): Promise<void> {
	const key = await assertApiKeyBelongsToTeam(db, apiKeyId, teamId);
	if (!key) throw new Error(`API key ${apiKeyId} not found in team ${teamId}`);

	// F-06-012: verify the document belongs to the same team before deleting the
	// override, consistent with setCollectionScopes which validates collectionId
	// against teamId. Without this check, a caller could remove overrides for
	// documents from foreign teams (no read-leak, but inconsistent ACL state).
	const [doc] = await db
		.select({ id: documents.id })
		.from(documents)
		.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)))
		.limit(1);
	if (!doc) throw new Error(`Document ${documentId} not found in team ${teamId}`);

	await db
		.delete(apiKeyDocumentOverrides)
		.where(
			and(
				eq(apiKeyDocumentOverrides.apiKeyId, apiKeyId),
				eq(apiKeyDocumentOverrides.documentId, documentId)
			)
		);
}

/** Returns all document overrides for an API key. */
export async function getDocumentOverrides(
	db: Db,
	apiKeyId: string
): Promise<Array<{ documentId: string; access: ApiKeyAccessLevel }>> {
	return db
		.select({
			documentId: apiKeyDocumentOverrides.documentId,
			access: apiKeyDocumentOverrides.access,
		})
		.from(apiKeyDocumentOverrides)
		.where(eq(apiKeyDocumentOverrides.apiKeyId, apiKeyId));
}
