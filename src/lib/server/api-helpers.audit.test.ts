import { describe, it, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';
import { auditEvents } from '#lib/server/db/schema/index.ts';
import { logAuditFromEvent } from './api-helpers';

describe('logAuditFromEvent (E1.2)', () => {
	const { getDb } = useTestTransaction();

	function stubEvent(db: unknown, user: { id: string; teamId: string } | null) {
		return {
			locals: { db, user },
			getClientAddress: () => '198.51.100.9',
			request: new Request('http://localhost/api/documents.create', {
				headers: { 'user-agent': 'TestAgent/1.0' },
			}),
		} as never;
	}

	it('derives actor/team/ip/userAgent from the request', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('audit-evt', db);
		const docId = '33333333-3333-4333-8333-333333333333';

		await logAuditFromEvent(stubEvent(db, { id: user.id, teamId: team.id }), {
			action: 'document.delete',
			resourceType: 'document',
			resourceId: docId,
			metadata: { title: 'Secret' },
			severity: 'warning',
		});

		const [row] = await db
			.select()
			.from(auditEvents)
			.where(and(eq(auditEvents.teamId, team.id), eq(auditEvents.action, 'document.delete')));
		expect(row).toMatchObject({
			actorId: user.id,
			resourceType: 'document',
			resourceId: docId,
			ipAddress: '198.51.100.9',
			userAgent: 'TestAgent/1.0',
			severity: 'warning',
			outcome: 'success',
		});
		expect(row?.metadata).toEqual({ title: 'Secret' });
	});

	it('is a no-op for unauthenticated requests and never throws', async () => {
		const db = getDb();
		const { team } = await seedTestTeam('audit-noauth', db);
		await expect(
			logAuditFromEvent(stubEvent(db, null), {
				action: 'document.create',
				resourceType: 'document',
			})
		).resolves.toBeUndefined();
		const rows = await db.select().from(auditEvents).where(eq(auditEvents.teamId, team.id));
		expect(rows).toHaveLength(0);
	});
});
