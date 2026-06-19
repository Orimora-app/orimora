import { eq } from 'drizzle-orm';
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
};
