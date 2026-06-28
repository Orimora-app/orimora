import { type SQL, and, eq } from 'drizzle-orm';
import { apiKeys } from '../db/schema';
import type { DbOrTx } from '../db';

type ApiKeyInsert = typeof apiKeys.$inferInsert;
/** Columns an api-key write may set (everything except identity/creation). */
type ApiKeyPatch = Partial<Omit<ApiKeyInsert, 'id' | 'createdAt'>>;

/**
 * Data-access for the `api_keys` aggregate (M-4). Single write-point for the
 * table — the repo-boundary gate forbids `db.insert/update/delete(apiKeys)`
 * elsewhere. Writes are owner/team-scoped revokes, flag flips, and lastUsedAt
 * touches with varied predicates, so the surface is the generic insert +
 * predicate-based update; the predicates (and the authz they encode) stay in the
 * services. Returns the drizzle builder so callers append `.returning(...)` (or
 * `.catch(...)` for the fire-and-forget lastUsedAt touch).
 *
 * No `updatedAt` bump — the table has no such column.
 */
export const apiKeyRepository = {
	/** Single insert. Returns the builder so callers pick `.returning()`. */
	insert(db: DbOrTx, values: ApiKeyInsert) {
		return db.insert(apiKeys).values(values);
	},

	/** Predicate-based update (revoke, flag flip, lastUsedAt). Caller passes the full WHERE. */
	updateWhere(db: DbOrTx, where: SQL | undefined, patch: ApiKeyPatch) {
		if (!where) throw new Error('apiKeyRepository.updateWhere requires a predicate');
		return db.update(apiKeys).set(patch).where(where);
	},

	/**
	 * Re-points a key's owner-binding (E7 ownership transfer). The owner (`userId`)
	 * is the key's capability source — changing it is the whole transfer. Team-scoped
	 * so a transfer can never move a key across teams. Returns the builder; the
	 * service appends `.returning(...)` and runs it inside the accept transaction.
	 */
	setOwner(db: DbOrTx, args: { keyId: string; teamId: string; userId: string }) {
		return db
			.update(apiKeys)
			.set({ userId: args.userId })
			.where(and(eq(apiKeys.id, args.keyId), eq(apiKeys.teamId, args.teamId)));
	},
};
