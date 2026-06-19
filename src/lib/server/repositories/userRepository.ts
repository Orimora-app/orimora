import { and, eq, isNull } from 'drizzle-orm';
import { users } from '../db/schema';
import { normalizeEmail } from '../utils/normalize-email';
import type { DbOrTx } from '../db';

/**
 * Thin data-access for the `users` aggregate (M-4 pilot). It owns the email
 * normalization invariant (C1): every lookup and insert routes the address
 * through {@link normalizeEmail}, so a caller can no longer drift into
 * "user not found" by forgetting to trim/lowercase.
 *
 * Business rules (registration policy, the first-user exception, fan-outs) stay
 * in the domain layer — this object only reads/writes the row. It takes `DbOrTx`
 * as the first parameter so it composes inside a caller's transaction.
 */
export const userRepository = {
	findByEmail(db: DbOrTx, email: string) {
		return db
			.select({ id: users.id, locale: users.locale })
			.from(users)
			.where(eq(users.email, normalizeEmail(email)))
			.limit(1);
	},

	create(db: DbOrTx, input: { email: string; name?: string }) {
		const email = normalizeEmail(input.email);
		const name = input.name?.trim() || email.split('@')[0] || email;
		return db
			.insert(users)
			.values({ email, name })
			.returning({ id: users.id, locale: users.locale });
	},

	/**
	 * JIT-binds a user to a team — but ONLY when they are not already on one
	 * (`teamId IS NULL` guard), so an existing member is never silently
	 * reassigned. Idempotent. Callers that must reject a cross-tenant match
	 * (A3-H-1) re-read the user's `teamId` afterwards; this owns just the guarded
	 * write so the guard cannot be forgotten at a call site.
	 */
	async attachToTeam(db: DbOrTx, userId: string, teamId: string): Promise<void> {
		await db
			.update(users)
			.set({ teamId, updatedAt: new Date() })
			.where(and(eq(users.id, userId), isNull(users.teamId)));
	},
};
