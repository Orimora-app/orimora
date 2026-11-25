import { and, eq } from 'drizzle-orm';
import { userIdentities, type UserIdentity } from '../db/schema';
import type { DbOrTx } from '../db';

/**
 * Data-access for `user_identities`. Single write-point for the table — the
 * repo-boundary gate forbids `db.insert/update/delete(userIdentities)`
 * elsewhere. Which identity may be linked to which account is decided in
 * `services/auth/external-login.ts`; this repository only owns the rows.
 */
export const userIdentityRepository = {
	/** The link for an identity at a provider, if one exists. */
	async findBySubject(
		db: DbOrTx,
		issuerKey: string,
		subject: string
	): Promise<UserIdentity | null> {
		const [row] = await db
			.select()
			.from(userIdentities)
			.where(
				and(eq(userIdentities.issuerKey, issuerKey), eq(userIdentities.subject, subject))
			)
			.limit(1);
		return row ?? null;
	},

	/** The link an account already has at a provider, if any. */
	async findByUser(db: DbOrTx, issuerKey: string, userId: string): Promise<UserIdentity | null> {
		const [row] = await db
			.select()
			.from(userIdentities)
			.where(and(eq(userIdentities.issuerKey, issuerKey), eq(userIdentities.userId, userId)))
			.limit(1);
		return row ?? null;
	},

	/**
	 * Links an account to an identity. Returns `false` when either the identity
	 * or the account's slot at this provider was taken in the meantime (a
	 * concurrent first sign-in); the caller re-reads and decides.
	 */
	async link(
		db: DbOrTx,
		values: { userId: string; issuerKey: string; subject: string; emailAtLink: string }
	): Promise<boolean> {
		const inserted = await db
			.insert(userIdentities)
			.values({ ...values, lastLoginAt: new Date() })
			.onConflictDoNothing()
			.returning({ id: userIdentities.id });
		return inserted.length > 0;
	},

	/** Records a sign-in through an existing link. */
	async touch(db: DbOrTx, id: string): Promise<void> {
		await db
			.update(userIdentities)
			.set({ lastLoginAt: new Date() })
			.where(eq(userIdentities.id, id));
	},

	/** Removes every link of an account (account erasure). Returns the number removed. */
	async deleteAllForUser(db: DbOrTx, userId: string): Promise<number> {
		const removed = await db
			.delete(userIdentities)
			.where(eq(userIdentities.userId, userId))
			.returning({ id: userIdentities.id });
		return removed.length;
	},

	/**
	 * Removes every link to one provider: the provider was deleted, or now points
	 * at a different identity provider, where the same subject is someone else.
	 */
	async deleteAllForIssuer(db: DbOrTx, issuerKey: string): Promise<number> {
		const removed = await db
			.delete(userIdentities)
			.where(eq(userIdentities.issuerKey, issuerKey))
			.returning({ id: userIdentities.id });
		return removed.length;
	},

	/** Removes one link of an account at a provider (an admin resolving a mismatch). */
	async unlink(db: DbOrTx, issuerKey: string, userId: string): Promise<boolean> {
		const removed = await db
			.delete(userIdentities)
			.where(and(eq(userIdentities.issuerKey, issuerKey), eq(userIdentities.userId, userId)))
			.returning({ id: userIdentities.id });
		return removed.length > 0;
	},
};
