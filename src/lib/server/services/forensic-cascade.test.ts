/**
 * F-05-001 + F-05-002 — forensic preservation under hard-delete cascades.
 *
 * These integration tests assert the SQL-level FK behaviour we changed in
 * migrations 0054 + 0055:
 *
 *   F-05-001  audit_events.actor_id  → SET NULL when actor user is deleted
 *   F-05-002  webhook_deliveries.webhook_id → SET NULL when webhook is deleted
 *             webhook_deliveries.team_id    → present + CASCADE on team-delete
 *
 * Without these guarantees, deleting a user erases their entire audit trail
 * (including security-relevant rows about OTHER users), and deleting a
 * webhook erases its delivery history (HTTP statuses, response bodies, retry
 * trail) — both severely damaging post-incident forensics.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	auditEvents,
	webhookDeliveries,
	webhooks,
	users as usersTable,
} from '#lib/server/db/schema/index.ts';
import { logAuditEvent } from './audit';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

describe('F-05-001 — audit_events.actor_id SET NULL on user delete', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let aliceId: string;
	let bobId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('forensic-audit-' + Date.now(), db);
		teamId = team.id;
		aliceId = user.id;

		const bob = takeFirst(
			await db
				.insert(usersTable)
				.values({
					email: `bob-forensic-${Date.now()}@example.com`,
					name: 'Bob',
					teamId,
				})
				.returning(),
			'forensic:bob'
		);
		bobId = bob.id;
	});

	it('preserves the audit row and nulls actor_id when the actor user is deleted', async () => {
		const db = getDb();

		// Alice (actor) records that she suspended Bob.
		await logAuditEvent(db, {
			teamId,
			actorId: aliceId,
			action: 'user.suspend',
			resourceType: 'user',
			resourceId: bobId,
			metadata: { reason: 'forensic-test' },
			ipAddress: '203.0.113.7',
		});

		// Hard-delete Alice.
		await db.delete(usersTable).where(eq(usersTable.id, aliceId));

		const rows = await db.select().from(auditEvents).where(eq(auditEvents.resourceId, bobId));

		// The row about Bob must survive — forensic evidence does not disappear
		// just because the actor was deleted.
		const suspendRow = rows.find((r) => r.action === 'user.suspend');
		expect(suspendRow).toBeDefined();
		expect(suspendRow?.actorId).toBeNull(); // SET NULL fired.
		expect(suspendRow?.resourceId).toBe(bobId);
		expect(suspendRow?.ipAddress).toBe('203.0.113.7');
		expect(suspendRow?.metadata).toMatchObject({ reason: 'forensic-test' });
	});
});

describe('F-05-002 — webhook_deliveries survive webhook hard-delete', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('forensic-webhook-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
	});

	it('detaches the delivery row (webhook_id → NULL) and keeps team_id when the webhook is deleted', async () => {
		const db = getDb();

		// Seed a webhook + one delivery row by hand. The dispatch path is
		// covered by webhooks.dispatch.test.ts; here we only care about the
		// FK cascade behaviour at the SQL level.
		const wh = takeFirst(
			await db
				.insert(webhooks)
				.values({
					teamId,
					createdById: userId,
					name: 'forensic webhook',
					url: 'https://example.com/forensic',
					secret: 'x'.repeat(32),
					events: ['document.created'],
				})
				.returning(),
			'forensic:wh'
		);

		const delivery = takeFirst(
			await db
				.insert(webhookDeliveries)
				.values({
					webhookId: wh.id,
					teamId,
					event: 'document.created',
					url: wh.url,
					requestBody: '{"sample":true}',
					responseStatus: 200,
					responseBody: 'OK',
					durationMs: 42,
					success: true,
				})
				.returning(),
			'forensic:delivery'
		);

		await db.delete(webhooks).where(eq(webhooks.id, wh.id));

		const [after] = await db
			.select()
			.from(webhookDeliveries)
			.where(eq(webhookDeliveries.id, delivery.id));

		expect(after).toBeDefined();
		expect(after?.webhookId).toBeNull(); // SET NULL fired.
		expect(after?.teamId).toBe(teamId); // tenant scope preserved.
		expect(after?.responseStatus).toBe(200);
		expect(after?.responseBody).toBe('OK');
		expect(after?.url).toBe('https://example.com/forensic');
	});
});
