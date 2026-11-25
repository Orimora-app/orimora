/**
 * M-6 — audit log persistence (compliance-critical path, previously untested).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { logAuditEvent, listAuditEvents, purgeOldAuditEvents } from './audit';
import { auditEvents } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import { runWithRequestContext } from '#lib/server/observability/request-context.ts';

describe('audit service (M-6)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let actorId: string;

	beforeAll(async () => {
		const seed = await seedTestTeam('audit-' + Date.now(), getDb());
		teamId = seed.team.id;
		actorId = seed.user.id;
	});

	it('persists an event with all fields and lists it back', async () => {
		const db = getDb();
		await logAuditEvent(db, {
			teamId,
			actorId,
			action: 'api_key.revoke',
			resourceType: 'api_key',
			resourceId: '11111111-1111-4111-8111-111111111111',
			metadata: { reason: 'rotation' },
			ipAddress: '203.0.113.7',
		});

		const events = await listAuditEvents(db, teamId);
		const row = events.find((e) => e.action === 'api_key.revoke');
		expect(row).toBeTruthy();
		expect(row).toMatchObject({
			teamId,
			actorId,
			resourceType: 'api_key',
			resourceId: '11111111-1111-4111-8111-111111111111',
			ipAddress: '203.0.113.7',
		});
		expect(row?.metadata).toEqual({ reason: 'rotation' });
	});

	it('defaults optional fields to null', async () => {
		const db = getDb();
		await logAuditEvent(db, {
			teamId,
			actorId,
			action: 'team.update',
			resourceType: 'team',
		});
		const events = await listAuditEvents(db, teamId);
		const row = events.find((e) => e.action === 'team.update');
		expect(row?.resourceId).toBeNull();
		expect(row?.metadata).toBeNull();
		expect(row?.ipAddress).toBeNull();
	});

	it('defaults outcome=success, severity=info and auto-fills correlationId (E3.1)', async () => {
		const db = getDb();
		await runWithRequestContext({ correlationId: 'corr-abc' }, () =>
			logAuditEvent(db, {
				teamId,
				actorId,
				action: 'document.delete',
				resourceType: 'document',
				resourceId: '22222222-2222-4222-8222-222222222222',
			})
		);
		const [row] = await db
			.select()
			.from(auditEvents)
			.where(and(eq(auditEvents.teamId, teamId), eq(auditEvents.action, 'document.delete')));
		expect(row?.outcome).toBe('success');
		expect(row?.severity).toBe('info');
		expect(row?.correlationId).toBe('corr-abc');
	});

	it('records explicit outcome/severity/userAgent (E3.1)', async () => {
		const db = getDb();
		await logAuditEvent(db, {
			teamId,
			actorId,
			action: 'auth.login_failed',
			resourceType: 'user',
			outcome: 'failure',
			severity: 'warning',
			userAgent: 'Mozilla/5.0 test',
			correlationId: 'corr-xyz',
		});
		const [row] = await db
			.select()
			.from(auditEvents)
			.where(
				and(eq(auditEvents.teamId, teamId), eq(auditEvents.action, 'auth.login_failed'))
			);
		expect(row?.outcome).toBe('failure');
		expect(row?.severity).toBe('warning');
		expect(row?.userAgent).toBe('Mozilla/5.0 test');
		expect(row?.correlationId).toBe('corr-xyz');
	});

	it('isolates events by team', async () => {
		const db = getDb();
		const other = await seedTestTeam('audit-other-' + Date.now(), db);
		await logAuditEvent(db, {
			teamId: other.team.id,
			actorId: other.user.id,
			action: 'team.update',
			resourceType: 'team',
		});
		const mine = await listAuditEvents(db, teamId);
		expect(mine.every((e) => e.teamId === teamId)).toBe(true);
	});

	it('purgeOldAuditEvents removes only events older than the retention window', async () => {
		const db = getDb();
		// Insert an event and back-date it well beyond the retention window.
		await logAuditEvent(db, {
			teamId,
			actorId,
			action: 'document.delete',
			resourceType: 'document',
		});
		const [old] = await listAuditEvents(db, teamId, { limit: 1 });
		await db
			.update(auditEvents)
			.set({ createdAt: new Date('2000-01-01T00:00:00Z') })
			.where(eq(auditEvents.id, old!.id));

		const purged = await purgeOldAuditEvents(db, 30);
		expect(purged).toBeGreaterThanOrEqual(1);

		const remaining = await listAuditEvents(db, teamId);
		expect(remaining.some((e) => e.id === old!.id)).toBe(false);
		// Recent events survive.
		expect(remaining.length).toBeGreaterThan(0);
	});
});
