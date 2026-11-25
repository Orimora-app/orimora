import { and, desc, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	folderConnections,
	apiKeys,
	collections,
	type FolderConnectionServiceType,
	FOLDER_CONNECTION_SERVICE_TYPES,
} from '#lib/server/db/schema/index.ts';
import { assertResourceAccess, AccessDeniedError, type ServiceActor } from './access-control';
import { createApiKey } from './api-keys';
import { apiKeyRepository } from '#lib/server/repositories/apiKeyRepository.ts';
import { setCollectionScopes } from './api-key-access';
import { logAuditEvent } from './audit';

/**
 * First-class folder shares (internal/backlog/design-folder-share.md). A share = a named
 * "folder → service" connection whose external read access rides entirely on a
 * **restricted, read-only, published-only** API key scoped to the one collection.
 * This service only composes existing, audited primitives — no new auth path.
 *
 * Two-level authorization (fail-closed) on every mutating/read operation:
 *   1. capability `collection.share` (granular, Admin-only by default)
 *   2. resource permission `write` on THIS collection (owner or write grant).
 *      NB: `assertResourceAccess` deliberately excludes the owner-bypass for the
 *      `admin` level, so `admin` would lock out the collection's own owner.
 *      `write` is the correct owner-inclusive "works in / controls this folder"
 *      bar; combined with the publishing.manage capability it prevents exposing
 *      a folder you have no real access to (IDOR).
 */

const SHARE_GATE = { capability: 'collection.share' as const };

export interface FolderShareRow {
	id: string;
	collectionId: string;
	serviceType: FolderConnectionServiceType;
	createdAt: Date;
	/** Display prefix of the backing key (e.g. "kb_abcd12") — not sensitive. */
	keyPrefix: string;
	lastUsedAt: Date | null;
}

export interface CreatedFolderShare {
	id: string;
	collectionId: string;
	serviceType: FolderConnectionServiceType;
	createdAt: Date;
	keyPrefix: string;
	/** Raw read token — shown ONCE, never retrievable again. */
	token: string;
}

function assertServiceType(value: string): asserts value is FolderConnectionServiceType {
	if (!(FOLDER_CONNECTION_SERVICE_TYPES as readonly string[]).includes(value)) {
		throw new Error(`Unknown folder-connection service type: ${value}`);
	}
}

/**
 * Creates a folder share: mints a locked-down read key (restricted, read,
 * published-only), scopes it to the collection, and records the connection.
 * Atomic. Returns the raw token once.
 */
export async function createFolderShare(
	db: DbOrTx,
	actor: ServiceActor,
	input: { collectionId: string; serviceType: string }
): Promise<CreatedFolderShare> {
	assertServiceType(input.serviceType);
	// Capture the narrowed value: the closure below loses property narrowing.
	const serviceType: FolderConnectionServiceType = input.serviceType;
	await assertResourceAccess(
		db,
		actor,
		{ kind: 'collection', id: input.collectionId },
		'write',
		SHARE_GATE
	);

	const [collection] = await db
		.select({ name: collections.name })
		.from(collections)
		.where(
			and(
				eq(collections.id, input.collectionId),
				eq(collections.teamId, actor.teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);
	if (!collection) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'collection', id: input.collectionId });
	}

	return db.transaction(async (tx) => {
		// Locked-down credential: read-only, allowlist mode, published-only.
		const key = await createApiKey(
			tx,
			actor.userId,
			actor.teamId,
			`Freigabe: ${collection.name} → ${serviceType}`,
			['read'],
			{ restrictedMode: true, publishedOnly: true }
		);
		// Scope it to exactly this one collection (read).
		await setCollectionScopes(tx, key.id, actor.teamId, [
			{ collectionId: input.collectionId, access: 'read' },
		]);

		const [row] = await tx
			.insert(folderConnections)
			.values({
				teamId: actor.teamId,
				collectionId: input.collectionId,
				serviceType,
				apiKeyId: key.id,
				createdById: actor.userId,
			})
			.returning({ id: folderConnections.id, createdAt: folderConnections.createdAt });

		await logAuditEvent(tx, {
			teamId: actor.teamId,
			actorId: actor.userId,
			action: 'folder_connection.create',
			resourceType: 'collection',
			resourceId: input.collectionId,
			metadata: { serviceType, connectionId: row!.id },
		});

		return {
			id: row!.id,
			collectionId: input.collectionId,
			serviceType,
			createdAt: row!.createdAt,
			keyPrefix: key.keyPrefix,
			token: key.token,
		};
	});
}

/** Lists active folder shares of a collection (no secrets — prefix only). */
export async function listFolderShares(
	db: DbOrTx,
	actor: ServiceActor,
	collectionId: string
): Promise<FolderShareRow[]> {
	await assertResourceAccess(
		db,
		actor,
		{ kind: 'collection', id: collectionId },
		'write',
		SHARE_GATE
	);

	const rows = await db
		.select({
			id: folderConnections.id,
			collectionId: folderConnections.collectionId,
			serviceType: folderConnections.serviceType,
			createdAt: folderConnections.createdAt,
			keyPrefix: apiKeys.keyPrefix,
			lastUsedAt: apiKeys.lastUsedAt,
		})
		.from(folderConnections)
		.innerJoin(apiKeys, eq(apiKeys.id, folderConnections.apiKeyId))
		.where(
			and(
				eq(folderConnections.teamId, actor.teamId),
				eq(folderConnections.collectionId, collectionId),
				isNull(apiKeys.revokedAt)
			)
		)
		.orderBy(desc(folderConnections.createdAt));

	return rows;
}

/**
 * Revokes a folder share: revokes the backing key (credential dies immediately)
 * and removes the connection row. Atomic. Re-checks two-level auth on the
 * connection's own collection.
 */
export async function revokeFolderShare(
	db: DbOrTx,
	actor: ServiceActor,
	shareId: string
): Promise<void> {
	const [conn] = await db
		.select({
			id: folderConnections.id,
			collectionId: folderConnections.collectionId,
			apiKeyId: folderConnections.apiKeyId,
		})
		.from(folderConnections)
		.where(and(eq(folderConnections.id, shareId), eq(folderConnections.teamId, actor.teamId)))
		.limit(1);
	if (!conn) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'collection', id: shareId });
	}

	await assertResourceAccess(
		db,
		actor,
		{ kind: 'collection', id: conn.collectionId },
		'write',
		SHARE_GATE
	);

	await db.transaction(async (tx) => {
		// Revoke the backing read credential (pull shares only — git_mirror has no
		// api_key_id). Team-scoped; any collection admin who manages the share may revoke.
		if (conn.apiKeyId !== null) {
			await apiKeyRepository.updateWhere(
				tx,
				and(eq(apiKeys.id, conn.apiKeyId), eq(apiKeys.teamId, actor.teamId)),
				{ revokedAt: new Date() }
			);
		}
		await tx.delete(folderConnections).where(eq(folderConnections.id, conn.id));

		await logAuditEvent(tx, {
			teamId: actor.teamId,
			actorId: actor.userId,
			action: 'folder_connection.revoke',
			resourceType: 'collection',
			resourceId: conn.collectionId,
			metadata: { connectionId: conn.id },
		});
	});
}
