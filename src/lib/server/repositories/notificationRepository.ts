import { type SQL } from 'drizzle-orm';
import { notifications } from '../db/schema';
import type { DbOrTx } from '../db';

type NotificationInsert = typeof notifications.$inferInsert;
/** Columns a notification write may set (everything except identity/creation). */
type NotificationPatch = Partial<Omit<NotificationInsert, 'id' | 'createdAt'>>;

/**
 * Data-access for the `notifications` aggregate (M-4). Single write-point for the
 * table — the repo-boundary gate forbids `db.insert/update/delete(notifications)`
 * elsewhere. The notification flow has many predicate shapes (owner-scoped reads,
 * team-wide mark-all, retention/orphan prunes with subqueries), so the write
 * surface is the generic insert + predicate-based update/delete; the predicates
 * (and the authz they encode) stay in the services. Returns the drizzle builder
 * so callers append a typed `.returning(...)`.
 *
 * No `updatedAt` bump — the table is append-mostly (only `read` / `emailSent`
 * flip) and has no such column.
 */
export const notificationRepository = {
	/** Single or bulk insert. Returns the builder so callers pick `.returning()`. */
	insert(db: DbOrTx, values: NotificationInsert | NotificationInsert[]) {
		// Drizzle's `.values()` has distinct single/array overloads — narrow so the
		// union resolves to one of them instead of failing overload resolution.
		return Array.isArray(values)
			? db.insert(notifications).values(values)
			: db.insert(notifications).values(values);
	},

	/** Predicate-based update (mark read / email-sent). Caller passes the full WHERE. */
	updateWhere(db: DbOrTx, where: SQL | undefined, patch: NotificationPatch) {
		if (!where) throw new Error('notificationRepository.updateWhere requires a predicate');
		return db.update(notifications).set(patch).where(where);
	},

	/** Predicate-based delete (erasure, retention/orphan prune). Caller passes the full WHERE. */
	deleteWhere(db: DbOrTx, where: SQL | undefined) {
		if (!where) throw new Error('notificationRepository.deleteWhere requires a predicate');
		return db.delete(notifications).where(where);
	},
};
