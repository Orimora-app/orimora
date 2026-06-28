import { type SQL } from 'drizzle-orm';
import { apiKeyOwnershipTransfers } from '../db/schema';
import type { DbOrTx } from '../db';

type TransferInsert = typeof apiKeyOwnershipTransfers.$inferInsert;
/** Columns a transfer write may set after creation (status transitions + response time). */
type TransferPatch = Partial<Pick<TransferInsert, 'status' | 'respondedAt'>>;

/**
 * Data-access for `api_key_ownership_transfers` (E7). Single write-point for the
 * table — the repo-boundary gate forbids `db.insert/update/delete(apiKeyOwnershipTransfers)`
 * elsewhere. The authz + state-machine rules live in `services/api-key-ownership.ts`;
 * this repo only owns the row write. Returns the drizzle builder so callers append
 * `.returning(...)` and run it inside their transaction.
 */
export const apiKeyOwnershipTransferRepository = {
	/** Create a pending transfer. Returns the builder so callers pick `.returning()`. */
	insert(db: DbOrTx, values: TransferInsert) {
		return db.insert(apiKeyOwnershipTransfers).values(values);
	},

	/** Predicate-based status transition (accept / cancel / expire). Caller passes the full WHERE. */
	updateWhere(db: DbOrTx, where: SQL | undefined, patch: TransferPatch) {
		if (!where)
			throw new Error('apiKeyOwnershipTransferRepository.updateWhere requires a predicate');
		return db.update(apiKeyOwnershipTransfers).set(patch).where(where);
	},
};
