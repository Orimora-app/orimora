/**
 * What an issuer may hand to an API key.
 *
 * A key acts as its owner: every request is authorised against the owner's
 * current capabilities and collection permissions as well as the key's own
 * access map (policies/CLAUDE.md, A3-H-14). The access map can therefore only
 * narrow what the owner may do. This module keeps the map honest at the point
 * where it is written: no explicit grant for a collection the issuer cannot
 * access (L-4), so a key never looks broader than its issuer.
 *
 * Shared by the scopes route (changing an existing key) and key creation.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import {
	collections,
	type ApiKeyAccessLevel,
	type ApiKeyScope,
} from '#lib/server/db/schema/index.ts';
import {
	canAccessCollection,
	type ReadAccessContext,
} from '#lib/server/services/access-control.ts';
import { setCollectionScopes } from '#lib/server/services/api-key-access.ts';
import { createApiKey, type CreatedApiKey } from '#lib/server/services/api-keys.ts';

export interface CollectionScopeGrant {
	collectionId: string;
	access: ApiKeyAccessLevel;
}

/** Why a set of grants was refused. */
export type GrantRefusal =
	/** Unknown, trashed or another team's collection. */
	| { reason: 'not_in_team'; collectionIds: string[] }
	/** A restricted collection the issuer was not given access to. */
	| { reason: 'no_access' };

/**
 * `null` when `issuer` may hand out every grant in `scopes`, otherwise why not.
 * Hiding a collection (`none`) is always allowed. Read visibility is the gate;
 * the runtime check against the owner still applies on every request.
 */
export async function findGrantRefusal(
	db: Db,
	issuer: ReadAccessContext,
	scopes: CollectionScopeGrant[]
): Promise<GrantRefusal | null> {
	const requestedIds = [...new Set(scopes.map((s) => s.collectionId))];
	if (requestedIds.length === 0) return null;

	const rows = await db
		.select({ id: collections.id })
		.from(collections)
		.where(
			and(
				eq(collections.teamId, issuer.teamId),
				inArray(collections.id, requestedIds),
				isNull(collections.deletedAt)
			)
		);
	const inTeam = new Set(rows.map((r) => r.id));
	const missing = requestedIds.filter((id) => !inTeam.has(id));
	if (missing.length > 0) return { reason: 'not_in_team', collectionIds: missing };

	for (const scope of scopes) {
		if (scope.access === 'none') continue;
		if (!(await canAccessCollection(db, issuer, scope.collectionId))) {
			return { reason: 'no_access' };
		}
	}
	return null;
}

export type CreateKeyWithAccessResult =
	{ ok: true; key: CreatedApiKey } | { ok: false; refusal: GrantRefusal };

/**
 * Creates a key limited to the given collections: restricted mode on, and only
 * the listed collections reachable. Key and grants are written in one
 * transaction, so a key never exists for a moment with team-wide reach.
 */
export async function createApiKeyWithCollectionAccess(
	db: Db,
	issuer: ReadAccessContext,
	input: { name: string; scopes: ApiKeyScope[]; collectionScopes: CollectionScopeGrant[] }
): Promise<CreateKeyWithAccessResult> {
	const grants = input.collectionScopes.filter((s) => s.access !== 'none');
	const refusal = await findGrantRefusal(db, issuer, grants);
	if (refusal) return { ok: false, refusal };

	const key = await db.transaction(async (tx) => {
		const created = await createApiKey(
			tx,
			issuer.userId,
			issuer.teamId,
			input.name,
			input.scopes,
			{
				restrictedMode: true,
			}
		);
		await setCollectionScopes(tx, created.id, issuer.teamId, grants);
		return created;
	});
	return { ok: true, key };
}
