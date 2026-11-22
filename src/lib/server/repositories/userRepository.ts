import { and, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { users } from '../db/schema';
import { normalizeEmail } from '../utils/normalize-email';
import type { DbOrTx } from '../db';

type UserInsert = typeof users.$inferInsert;
/** Columns a single-user write may set (everything except identity/timestamps the repo controls). */
type UserPatch = Partial<Omit<UserInsert, 'id' | 'createdAt'>>;

/**
 * Data-access for the `users` aggregate (M-4). This is the SINGLE write-point for
 * the table — the repo-boundary gate (scripts/check-repo-boundary.mjs) forbids
 * `db.update/insert/delete(users)` anywhere else, so a schema or write-semantics
 * change (team-scoping, `updatedAt` bump, future write-side auditing) has exactly
 * one home and cannot drift.
 *
 * It deliberately is NOT a wall of anaemic per-column setters: invariant-bearing
 * and bulk operations get named methods; the long tail of single-user field
 * writes goes through the generic, team-scopable {@link update}. Domain rules
 * (last-admin guard, anonymisation policy, token minting) stay in the services —
 * the repo owns only the row write + identity normalization (C1).
 */
export const userRepository = {
	findByEmail(db: DbOrTx, email: string) {
		return db
			.select({ id: users.id, locale: users.locale })
			.from(users)
			.where(eq(users.email, normalizeEmail(email)))
			.limit(1);
	},

	/** True when at least one user row exists. Uncached: the first-account rule depends on it. */
	async hasAny(db: DbOrTx): Promise<boolean> {
		const rows = await db.select({ id: users.id }).from(users).limit(1);
		return rows.length > 0;
	},

	/** Single insert point — normalizes the email (C1). Returns the drizzle builder so callers pick `.returning()`. */
	insert(db: DbOrTx, values: UserInsert) {
		return db.insert(users).values({ ...values, email: normalizeEmail(values.email) });
	},

	/** Convenience create for the auth path: derives a name from the local-part when absent. */
	create(db: DbOrTx, input: { email: string; name?: string }) {
		const email = normalizeEmail(input.email);
		const name = input.name?.trim() || email.split('@')[0] || email;
		return db
			.insert(users)
			.values({ email, name })
			.returning({ id: users.id, locale: users.locale });
	},

	/**
	 * The single team-scoped single-user write path. Always bumps `updatedAt`.
	 * Returns the drizzle builder so the caller appends a typed `.returning(...)`.
	 * Pass `teamId` to scope the write to the user's team (tenant isolation).
	 */
	update(db: DbOrTx, where: { id: string; teamId?: string }, patch: UserPatch) {
		const conds: SQL[] = [eq(users.id, where.id)];
		if (where.teamId !== undefined) conds.push(eq(users.teamId, where.teamId));
		return db
			.update(users)
			.set({ ...patch, updatedAt: new Date() })
			.where(and(...conds));
	},

	/**
	 * Lower-level write for the rare predicate-based updates that the id/teamId
	 * {@link update} cannot express — notably the atomic single-use token claims
	 * (account-deletion / email-change, A3-L-2), where the WHERE must match on the
	 * token + expiry so a concurrent replay finds 0 rows. Caller passes the full
	 * predicate; returns the drizzle builder for a typed `.returning()`.
	 */
	updateWhere(db: DbOrTx, where: SQL | undefined, patch: UserPatch) {
		// Guard the footgun: a missing predicate would update EVERY user row.
		if (!where) throw new Error('userRepository.updateWhere requires a predicate');
		return db
			.update(users)
			.set({ ...patch, updatedAt: new Date() })
			.where(where);
	},

	/**
	 * JIT-binds a user to a team only if not already on one (`teamId IS NULL`
	 * guard) — never reassigns an existing member. Idempotent (A3-H-1).
	 */
	async attachToTeam(db: DbOrTx, userId: string, teamId: string): Promise<void> {
		await db
			.update(users)
			.set({ teamId, updatedAt: new Date() })
			.where(and(eq(users.id, userId), isNull(users.teamId)));
	},

	/** Detaches every member of a team (sets `teamId = null`) — used when a team is deleted. */
	async detachAllFromTeam(db: DbOrTx, teamId: string): Promise<void> {
		await db
			.update(users)
			.set({ teamId: null, updatedAt: new Date() })
			.where(eq(users.teamId, teamId));
	},

	/** Marks the given team users as system admins (setup/bootstrap). */
	async markSystemAdmins(db: DbOrTx, teamId: string, userIds: string[]): Promise<void> {
		if (userIds.length === 0) return;
		await db
			.update(users)
			.set({ isSystemAdmin: true, updatedAt: new Date() })
			.where(and(eq(users.teamId, teamId), inArray(users.id, userIds)));
	},
};
