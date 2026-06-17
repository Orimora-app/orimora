import { pgTable, uuid, text, timestamp, pgEnum } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

export const invitationStatusEnum = pgEnum('invitation_status', ['pending', 'accepted', 'revoked']);

export const invitations = pgTable('invitations', {
	id: uuid('id').primaryKey().defaultRandom(),
	teamId: uuid('team_id')
		.notNull()
		.references(() => teams.id, { onDelete: 'cascade' }),
	/** E-Mail der eingeladenen Person */
	email: text('email').notNull(),
	/** Hashed invite token (sha256), like magic links */
	tokenHash: text('token_hash').notNull().unique(),
	status: invitationStatusEnum('status').notNull().default('pending'),
	/** Who sent the invite */
	invitedById: uuid('invited_by_id').references(() => users.id, { onDelete: 'set null' }),
	/** Role that will be assigned on acceptance */
	role: text('role').notNull().default('member'),
	expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
	acceptedAt: timestamp('accepted_at', { withTimezone: true }),
	/** Set when an automated reminder email was sent (at most once per invitation). */
	reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
	/**
	 * BCP 47 locale of the invitee's preferred language, captured at invite
	 * creation from the inviting user's locale setting.
	 * F-20-006: used by the reminder cron so that follow-up emails respect the
	 * invitee's language (the original invite email already does this).
	 */
	locale: text('locale').notNull().default('en'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Invitation = typeof invitations.$inferSelect;
