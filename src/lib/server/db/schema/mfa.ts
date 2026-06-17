import { pgTable, uuid, text, timestamp, bigint, index } from 'drizzle-orm/pg-core';
import { users } from './users';

/**
 * TOTP multi-factor auth (E2.5).
 *
 * One `mfa_totp` row per user. "MFA enabled" = a row whose `confirmedAt` is set
 * (an unconfirmed row is an in-progress, inert enrollment). The base32 secret is
 * stored AES-256-GCM-encrypted (`mfaEncryptionKey`); `lastUsedStep` is the
 * high-water time-step that defeats same-window code replay.
 */
export const mfaTotp = pgTable('mfa_totp', {
	userId: uuid('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	secretEncrypted: text('secret_encrypted').notNull(),
	confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
	lastUsedStep: bigint('last_used_step', { mode: 'number' }),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type MfaTotp = typeof mfaTotp.$inferSelect;

/**
 * Single-use recovery codes (E2.5). One row per code; only the HMAC-SHA256 hash
 * is stored (`mfaBackupCodeSecret`). A code is consumed by setting `usedAt`.
 */
export const mfaBackupCodes = pgTable(
	'mfa_backup_codes',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		codeHash: text('code_hash').notNull(),
		usedAt: timestamp('used_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('mfa_backup_codes_user_idx').on(t.userId)]
);

export type MfaBackupCode = typeof mfaBackupCodes.$inferSelect;
