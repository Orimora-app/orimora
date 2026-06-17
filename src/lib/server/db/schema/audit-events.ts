import {
	pgTable,
	uuid,
	text,
	timestamp,
	jsonb,
	index,
	bigserial,
	bigint,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

/** Whether the audited action succeeded, failed, or was denied (E3.1). */
export const AUDIT_OUTCOMES = ['success', 'failure', 'denied'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/** Severity for triage/alerting (E3.1). */
export const AUDIT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const auditEvents = pgTable(
	'audit_events',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		// F-05-001: nullable + SET NULL preserves the forensic trail when an
		// actor user is hard-deleted (GDPR Art. 5/30 vs Art. 17). The row stays
		// available; only the actor identity is anonymised to null.
		actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
		action: text('action').notNull(),
		resourceType: text('resource_type').notNull(),
		resourceId: uuid('resource_id'),
		metadata: jsonb('metadata'),
		ipAddress: text('ip_address'),
		/** Client User-Agent at the time of the action (E3.1). */
		userAgent: text('user_agent'),
		/** Per-request correlation id, to join the event with logs/traces (E3.1). */
		correlationId: text('correlation_id'),
		/** 'success' | 'failure' | 'denied'. */
		outcome: text('outcome').$type<AuditOutcome>().notNull().default('success'),
		/** 'info' | 'warning' | 'critical'. */
		severity: text('severity').$type<AuditSeverity>().notNull().default('info'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		/**
		 * Monotonic sequence driving the SIEM exporter's cursor (E3.2). The `id`
		 * uuid is random and unusable for ordering. DB-assigned (bigserial), so
		 * inserts never set it.
		 */
		seq: bigserial('seq', { mode: 'number' }),
	},
	(t) => [
		index('audit_events_team_idx').on(t.teamId),
		index('audit_events_seq_idx').on(t.seq),
		index('audit_events_actor_idx').on(t.actorId),
		index('audit_events_created_idx').on(t.createdAt),
		index('audit_events_resource_idx').on(t.resourceType, t.resourceId),
		// E3.1: common audit queries — by action and by actor, newest-first per team.
		index('audit_events_team_action_created_idx').on(t.teamId, t.action, t.createdAt),
		index('audit_events_team_actor_created_idx').on(t.teamId, t.actorId, t.createdAt),
	]
);

export type AuditEvent = typeof auditEvents.$inferSelect;

/** E3.2 — per-stream high-water mark for the SIEM exporter's cursor. */
export const auditExportCursor = pgTable('audit_export_cursor', {
	stream: text('stream').primaryKey(),
	lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
