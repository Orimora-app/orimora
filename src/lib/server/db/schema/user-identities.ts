import { pgTable, text, timestamp, uuid, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { users } from './users';

/**
 * Links an account to its identity at an external sign-in provider.
 *
 * A provider's address for a user is mutable and can be reassigned; its
 * subject is not. Once a row exists, sign-in through that provider opens the
 * account by `(issuerKey, subject)` only, and the address in the token no
 * longer decides anything. The address is used once, to create the row.
 *
 * `issuerKey` names the trust anchor: `google`, `oidc-env:<issuer>` for the
 * instance-wide OIDC provider, `idp:<provider id>` for a team's provider.
 * `subject` is the `sub` claim (OIDC, Google) or the NameID (SAML). It is a
 * pseudonym chosen by the provider: never log it.
 */
export const userIdentities = pgTable(
	'user_identities',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		issuerKey: text('issuer_key').notNull(),
		subject: text('subject').notNull(),
		/** The address the provider reported when the link was made. For support, not for lookup. */
		emailAtLink: text('email_at_link').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
	},
	(t) => [
		// One account per identity.
		uniqueIndex('user_identities_issuer_subject_uq').on(t.issuerKey, t.subject),
		// One identity per account and provider: a second subject for the same
		// provider is a different person behind the same address, not a new link.
		uniqueIndex('user_identities_issuer_user_uq').on(t.issuerKey, t.userId),
		index('user_identities_user_id_idx').on(t.userId),
	]
);

export type UserIdentity = typeof userIdentities.$inferSelect;
export type NewUserIdentity = typeof userIdentities.$inferInsert;
