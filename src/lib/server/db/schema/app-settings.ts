import { pgTable, text, jsonb, timestamp } from 'drizzle-orm/pg-core';

/**
 * Global, instance-wide key/value settings — NOT per-team. Backups are a
 * single instance-wide concern (the whole DB + every team's uploads), so the
 * backup-encryption public key and its metadata live here rather than on
 * `teams.preferences`. Values are plain JSON; nothing stored here is secret
 * (the age public key is, by design, public — the private key is never
 * persisted server-side).
 */
export const appSettings = pgTable('app_settings', {
	key: text('key').primaryKey(),
	value: jsonb('value'),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type AppSetting = typeof appSettings.$inferSelect;
