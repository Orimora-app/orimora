import {
	pgTable,
	text,
	timestamp,
	uuid,
	integer,
	boolean,
	index,
	jsonb,
} from 'drizzle-orm/pg-core';
import { users } from './users';

/**
 * Stores WebAuthn/Passkey credentials. Each user can register multiple passkeys.
 * The `credentialId` is the base64url-encoded credential ID from the authenticator.
 */
export const webauthnCredentials = pgTable(
	'webauthn_credentials',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		credentialId: text('credential_id').notNull().unique(),
		publicKey: text('public_key').notNull(),
		counter: integer('counter').notNull().default(0),
		/** COSE algorithm identifier (e.g. -7 for ES256, -257 for RS256) */
		algorithm: integer('algorithm').notNull().default(-7),
		/** Authenticator transports (usb/nfc/ble/internal) — real jsonb array (F-05-016). */
		transports: jsonb('transports').$type<string[]>(),
		/** Whether this credential supports discoverable (resident key) login */
		discoverable: boolean('discoverable').notNull().default(false),
		/** User-given name for this passkey, e.g. "MacBook Pro", "iPhone" */
		name: text('name').notNull().default('Passkey'),
		/**
		 * Relying-party ID (the `APP_URL` hostname) this passkey was registered for.
		 * A passkey only works on that hostname, so after a domain change the rows
		 * of the old host stay but no longer count as a factor (PK-H-1). `null` =
		 * registered before this column existed; stamped on the next successful use.
		 */
		rpId: text('rp_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
	},
	(t) => [index('webauthn_credentials_user_id_idx').on(t.userId)]
);

export type WebauthnCredential = typeof webauthnCredentials.$inferSelect;
export type NewWebauthnCredential = typeof webauthnCredentials.$inferInsert;
