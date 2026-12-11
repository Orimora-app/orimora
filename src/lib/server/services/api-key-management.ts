/**
 * Managing API keys: the one place where a key is created, revoked or given a
 * different reach. Routes and form actions call these use cases and nothing
 * below them (`api-keys.ts`, `api-key-access.ts`).
 *
 * Every use case applies the same rules, in this order:
 *   1. The actor holds `developer.api_key` (else `AuthzError`).
 *   2. The key is the actor's own and not revoked.
 *   3. A folder-share token is not edited here: its reach belongs to the share.
 *   4. Nothing is granted that the actor cannot reach themself
 *      (`api-key-grants.ts`, L-4).
 *   5. After the write the MCP access-map cache for the key is dropped and the
 *      change is written to the audit log.
 *
 * Re-verification (step-up) is a property of the browser session and stays in
 * the transport layer (`api-key-http.ts`, the developers page action).
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import {
	apiKeys,
	documents,
	type ApiKeyAccessLevel,
	type ApiKeyScope,
} from '#lib/server/db/schema/index.ts';
import { AuthzError } from '#lib/server/errors.ts';
import { clearMcpAccessMap } from '#lib/server/mcp/access-map-store.ts';
import { actorCan } from '#lib/server/policies/index.ts';
import { canReadDocument, type ServiceActor } from '#lib/server/services/access-control.ts';
import {
	getCollectionScopes,
	removeDocumentOverride,
	setCollectionScopes,
	setDocumentOverride,
} from '#lib/server/services/api-key-access.ts';
import {
	findGrantRefusal,
	type CollectionScopeGrant,
	type GrantRefusal,
} from '#lib/server/services/api-key-grants.ts';
import {
	createApiKey,
	revokeApiKey,
	setApiKeyRestrictedMode,
	type CreatedApiKey,
} from '#lib/server/services/api-keys.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import type { AuditAction } from '#lib/server/services/audit-actions.ts';

/** Who manages the key, and from where (the address only feeds the audit log). */
export interface KeyManagementContext {
	actor: ServiceActor;
	ipAddress: string | null;
}

/** Why a change was not made. Expected outcomes, not errors. */
export type KeyChangeRefusal =
	/** No such key, another user's key, or a revoked one. */
	| { reason: 'key_not_found' }
	/** A folder-share token: its reach is set by the share, not here. */
	| { reason: 'share_token' }
	/** Unknown, trashed or another team's collection. */
	| { reason: 'collection_not_in_team'; collectionIds: string[] }
	/** A collection the actor cannot access. */
	| { reason: 'collection_not_allowed' }
	/** Unknown document, or one the actor cannot read. */
	| { reason: 'document_not_found' }
	/** A key limited to collections needs at least one. */
	| { reason: 'no_collections' };

export type KeyChangeResult = { ok: true } | { ok: false; refusal: KeyChangeRefusal };
export type KeyCreateResult =
	{ ok: true; key: CreatedApiKey } | { ok: false; refusal: KeyChangeRefusal };

/** `all`: whatever the owner reaches. A list: only these collections. */
export type KeyReach = 'all' | CollectionScopeGrant[];

const refused = (refusal: KeyChangeRefusal): { ok: false; refusal: KeyChangeRefusal } => ({
	ok: false,
	refusal,
});

/** Whether `actor` may manage API keys at all. */
export function mayManageKeys(actor: ServiceActor): boolean {
	return actorCan(actor, 'developer.api_key');
}

function assertMayManageKeys(actor: ServiceActor): void {
	if (!mayManageKeys(actor)) {
		throw new AuthzError('Managing API keys requires the developer.api_key capability');
	}
}

/** The actor's own live key, or why it cannot be edited. */
async function findEditableKey(
	db: Db,
	actor: ServiceActor,
	keyId: string
): Promise<{ ok: true } | { ok: false; refusal: KeyChangeRefusal }> {
	const [key] = await db
		.select({ publishedOnly: apiKeys.publishedOnly })
		.from(apiKeys)
		.where(
			and(
				eq(apiKeys.id, keyId),
				eq(apiKeys.userId, actor.userId),
				eq(apiKeys.teamId, actor.teamId),
				isNull(apiKeys.revokedAt)
			)
		)
		.limit(1);
	if (!key) return refused({ reason: 'key_not_found' });
	if (key.publishedOnly) return refused({ reason: 'share_token' });
	return { ok: true };
}

/** Closes a change: the next MCP call sees it, and the audit log records it. */
async function recordChange(
	db: Db,
	context: KeyManagementContext,
	keyId: string,
	action: AuditAction,
	metadata?: Record<string, unknown>
): Promise<void> {
	clearMcpAccessMap(context.actor.teamId, keyId);
	await auditBestEffort(db, {
		teamId: context.actor.teamId,
		actorId: context.actor.userId,
		action,
		resourceType: 'api_key',
		resourceId: keyId,
		metadata,
		ipAddress: context.ipAddress ?? undefined,
	});
}

function grantRefused(refusal: GrantRefusal): { ok: false; refusal: KeyChangeRefusal } {
	return refused(
		refusal.reason === 'not_in_team'
			? { reason: 'collection_not_in_team', collectionIds: refusal.collectionIds }
			: { reason: 'collection_not_allowed' }
	);
}

/** Creates a key that reaches `reach`. Never the token in the audit log. */
export async function createKey(
	db: Db,
	context: KeyManagementContext,
	input: { name: string; scopes?: ApiKeyScope[]; reach: KeyReach }
): Promise<KeyCreateResult> {
	const { actor } = context;
	assertMayManageKeys(actor);

	let key: CreatedApiKey;
	let collectionCount: number | null = null;
	if (input.reach === 'all') {
		key = await createApiKey(db, actor.userId, actor.teamId, input.name, input.scopes);
	} else {
		const grants = input.reach.filter((grant) => grant.access !== 'none');
		if (grants.length === 0) return refused({ reason: 'no_collections' });
		const refusal = await findGrantRefusal(db, actor, grants);
		if (refusal) return grantRefused(refusal);
		// One transaction: the key never exists for a moment with team-wide reach.
		key = await db.transaction(async (tx) => {
			const created = await createApiKey(
				tx,
				actor.userId,
				actor.teamId,
				input.name,
				input.scopes,
				{ restrictedMode: true }
			);
			await setCollectionScopes(tx, created.id, actor.teamId, grants);
			return created;
		});
		collectionCount = grants.length;
	}

	await recordChange(db, context, key.id, 'api_key.create', {
		name: key.name,
		scopes: key.scopes,
		keyPrefix: key.keyPrefix,
		restrictedMode: input.reach !== 'all',
		...(collectionCount !== null ? { collectionCount } : {}),
	});
	return { ok: true, key };
}

/** Revokes the actor's own key. Share tokens included: revoking only narrows. */
export async function revokeKey(
	db: Db,
	context: KeyManagementContext,
	keyId: string
): Promise<KeyChangeResult> {
	const { actor } = context;
	assertMayManageKeys(actor);

	const revoked = await revokeApiKey(db, keyId, actor.userId, actor.teamId);
	if (!revoked) return refused({ reason: 'key_not_found' });

	await recordChange(db, context, keyId, 'api_key.revoke');
	return { ok: true };
}

/** Switches a key between "whatever its owner reaches" and "listed collections only". */
export async function setKeyRestrictedMode(
	db: Db,
	context: KeyManagementContext,
	input: { keyId: string; restrictedMode: boolean }
): Promise<KeyChangeResult> {
	assertMayManageKeys(context.actor);
	const key = await findEditableKey(db, context.actor, input.keyId);
	if (!key.ok) return key;

	await setApiKeyRestrictedMode(db, input.keyId, context.actor.userId, input.restrictedMode);
	await recordChange(db, context, input.keyId, 'api_key.set_restricted_mode', {
		restrictedMode: input.restrictedMode,
	});
	return { ok: true };
}

/**
 * Replaces the key's collection grants with `grants`. Grants that are stored
 * but missing from `grants` are removed, which is also how grants the actor
 * can no longer give (see {@link describeKeyCollectionAccess}) disappear.
 */
export async function setKeyCollectionAccess(
	db: Db,
	context: KeyManagementContext,
	input: { keyId: string; grants: CollectionScopeGrant[] }
): Promise<KeyChangeResult> {
	const { actor } = context;
	assertMayManageKeys(actor);
	const key = await findEditableKey(db, actor, input.keyId);
	if (!key.ok) return key;

	const grants = input.grants.filter((grant) => grant.access !== 'none');
	const refusal = await findGrantRefusal(db, actor, grants);
	if (refusal) return grantRefused(refusal);

	await setCollectionScopes(db, input.keyId, actor.teamId, grants);
	await recordChange(db, context, input.keyId, 'api_key.set_collection_scopes', {
		scopeCount: grants.length,
		accessLevels: [...new Set(grants.map((grant) => grant.access))],
	});
	return { ok: true };
}

/** Sets the key's access to one document, regardless of its collection. */
export async function setKeyDocumentOverride(
	db: Db,
	context: KeyManagementContext,
	input: { keyId: string; documentId: string; access: ApiKeyAccessLevel }
): Promise<KeyChangeResult> {
	const { actor } = context;
	assertMayManageKeys(actor);
	const key = await findEditableKey(db, actor, input.keyId);
	if (!key.ok) return key;

	const [doc] = await db
		.select({
			id: documents.id,
			createdById: documents.createdById,
			collectionId: documents.collectionId,
		})
		.from(documents)
		.where(
			and(
				eq(documents.id, input.documentId),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	// Hiding a document (`none`) needs no read access; a document the actor
	// cannot read answers like one that does not exist.
	if (!doc) return refused({ reason: 'document_not_found' });
	if (input.access !== 'none' && !(await canReadDocument(db, actor, doc))) {
		return refused({ reason: 'document_not_found' });
	}

	await setDocumentOverride(db, input.keyId, actor.teamId, input.documentId, input.access);
	await recordChange(db, context, input.keyId, 'api_key.set_document_override', {
		documentId: input.documentId,
		access: input.access,
	});
	return { ok: true };
}

/** Removes a document override; the document falls back to its collection's grant. */
export async function removeKeyDocumentOverride(
	db: Db,
	context: KeyManagementContext,
	input: { keyId: string; documentId: string }
): Promise<KeyChangeResult> {
	const { actor } = context;
	assertMayManageKeys(actor);
	const key = await findEditableKey(db, actor, input.keyId);
	if (!key.ok) return key;

	// Trashed documents included: an override must stay removable while its
	// document is in the trash.
	const [doc] = await db
		.select({ id: documents.id })
		.from(documents)
		.where(and(eq(documents.id, input.documentId), eq(documents.teamId, actor.teamId)))
		.limit(1);
	if (!doc) return refused({ reason: 'document_not_found' });

	await removeDocumentOverride(db, input.keyId, actor.teamId, input.documentId);
	await recordChange(db, context, input.keyId, 'api_key.remove_document_override', {
		documentId: input.documentId,
	});
	return { ok: true };
}

export interface KeyCollectionAccess {
	/** Grants the actor could give again today. */
	grants: CollectionScopeGrant[];
	/**
	 * Stored grants the actor can no longer give: the collection was deleted or
	 * the actor lost access. They have no effect while that lasts, and the next
	 * {@link setKeyCollectionAccess} removes them. Only a count: the actor may
	 * no longer be allowed to see which collections these are.
	 */
	unavailableCount: number;
}

/** The key's collection grants, split into what still holds and what does not. */
export async function describeKeyCollectionAccess(
	db: Db,
	actor: ServiceActor,
	keyId: string
): Promise<KeyCollectionAccess> {
	const stored = await getCollectionScopes(db, keyId);
	const grants: CollectionScopeGrant[] = [];
	for (const grant of stored) {
		if ((await findGrantRefusal(db, actor, [grant])) === null) grants.push(grant);
	}
	return { grants, unavailableCount: stored.length - grants.length };
}
