/**
 * What a request may reach: the one place that answers it for API keys.
 *
 * A key acts as its owner (policies/CLAUDE.md, A3-H-14). Its reach is the
 * intersection of two things, and every answer here checks both:
 *   - the key's own grants (`AccessMap`): all of the team for an unrestricted
 *     key, the listed collections and documents for a restricted one;
 *   - what the owner may do today (restricted collections, per-resource ACL).
 * Checking the grants alone is how a member read restricted collections
 * through a self-minted key (AK-H-1).
 *
 * Routes and MCP tools ask a {@link Reach} and never read the access map
 * themselves (`lint:api-key-boundary`). A browser session has no key: its
 * reach is simply what the user may do, so callers need no `if (apiKey)`.
 *
 * Services called afterwards with the actor still enforce the owner's
 * permission and capabilities; this is the gate in front of them, not a
 * replacement.
 */
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import type { ApiKeyAccessLevel } from '#lib/server/db/schema/index.ts';
import {
	AccessDeniedError,
	assertResourceAccess,
	canAccessCollection,
	canReadDocument,
	type DocumentReadTarget,
	type ReadAccessContext,
	type ResourceSpec,
	type ServiceActor,
} from '#lib/server/services/access-control.ts';
import {
	canRead,
	canWrite,
	loadAccessMap,
	resolveCollectionAccess,
	resolveDocumentAccess,
	type AccessMap,
} from '#lib/server/services/api-key-access.ts';
import type { ValidatedApiKey } from '#lib/server/services/api-keys.ts';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';

type Level = 'read' | 'write';

export interface Reach {
	/**
	 * `true` for a key limited to listed collections. Such a key creates
	 * nothing outside them: no new collection, no document without one.
	 */
	readonly limitedToCollections: boolean;

	canReadDocument(doc: DocumentReadTarget): Promise<boolean>;
	canWriteDocument(doc: DocumentReadTarget): Promise<boolean>;
	canReadCollection(collectionId: string): Promise<boolean>;
	canWriteCollection(collectionId: string): Promise<boolean>;

	/**
	 * Runs a document list query and returns the rows within reach. `read`
	 * receives the owner's read context and must pass it to the query as
	 * `access`, so the owner filter runs in SQL; the key's grants are applied
	 * to the result.
	 */
	listed<T extends { id: string; collectionId: string | null }>(
		read: (access: ReadAccessContext) => Promise<T[]>
	): Promise<T[]>;

	/** The collections within reach (readable). */
	collections(): Promise<Awaited<ReturnType<typeof listCollectionsVisibleTo>>>;
}

const allows = (granted: ApiKeyAccessLevel, level: Level): boolean =>
	level === 'read' ? canRead(granted) : canWrite(granted);

/** Whether the key's grants cover `level` on the collection. A session has no key. */
function collectionGranted(map: AccessMap | null, level: Level, collectionId: string): boolean {
	return !map || allows(resolveCollectionAccess(map, collectionId), level);
}

/** Whether the key's grants cover `level` on the document. A session has no key. */
function documentGranted(
	map: AccessMap | null,
	level: Level,
	doc: { id: string; collectionId: string | null }
): boolean {
	return !map || allows(resolveDocumentAccess(map, doc.id, doc.collectionId), level);
}

/** Whether `owner` may write the resource; the service repeats this with capabilities. */
async function ownerMayWrite(
	db: Db,
	owner: ServiceActor,
	resource: ResourceSpec
): Promise<boolean> {
	try {
		await assertResourceAccess(db, owner, resource, 'write');
		return true;
	} catch (err) {
		if (err instanceof AccessDeniedError) return false;
		throw err;
	}
}

/**
 * The reach of `owner` narrowed by `map`. Pass `null` for a browser session.
 * Use {@link loadReach} unless the access map is already at hand (MCP cache).
 */
export function reachOf(db: Db, owner: ServiceActor, map: AccessMap | null): Reach {
	return {
		limitedToCollections: map?.restrictedMode ?? false,

		async canReadDocument(doc) {
			return documentGranted(map, 'read', doc) && canReadDocument(db, owner, doc);
		},
		async canWriteDocument(doc) {
			return (
				documentGranted(map, 'write', doc) &&
				ownerMayWrite(db, owner, { kind: 'document', id: doc.id })
			);
		},
		async canReadCollection(collectionId) {
			return (
				collectionGranted(map, 'read', collectionId) &&
				canAccessCollection(db, owner, collectionId)
			);
		},
		async canWriteCollection(collectionId) {
			return (
				collectionGranted(map, 'write', collectionId) &&
				ownerMayWrite(db, owner, { kind: 'collection', id: collectionId })
			);
		},
		async listed(read) {
			const rows = await read(owner);
			return rows.filter((doc) => documentGranted(map, 'read', doc));
		},
		async collections() {
			const visible = await listCollectionsVisibleTo(db, owner);
			return visible.filter((collection) => collectionGranted(map, 'read', collection.id));
		},
	};
}

/** The reach of a request: `apiKey` is `null` for a browser session. */
export async function loadReach(
	db: Db,
	owner: ServiceActor,
	apiKey: ValidatedApiKey | null
): Promise<Reach> {
	return reachOf(db, owner, apiKey ? await loadAccessMap(db, apiKey) : null);
}
