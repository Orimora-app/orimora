import { describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { auditEvents, type AuditEvent } from '$lib/server/db/schema';
import {
	getCursor,
	bumpCursor,
	readBatch,
	drainOnce,
	eventToJson,
	formatSyslog,
} from './audit-export';

describe('audit-export (E3.2)', () => {
	const { getDb } = useTestTransaction();

	/** Park the cursor at the current high-water so a test only sees its own events. */
	async function startFresh(db: ReturnType<typeof getDb>): Promise<number> {
		const [row] = await db
			.select({ max: sql<number>`coalesce(max(${auditEvents.seq}), 0)` })
			.from(auditEvents);
		const start = Number(row?.max ?? 0);
		await bumpCursor(db, start);
		return start;
	}

	async function insertEvents(
		db: ReturnType<typeof getDb>,
		teamId: string,
		count: number,
		ageMs = 60_000
	): Promise<void> {
		const at = new Date(Date.now() - ageMs);
		for (let i = 0; i < count; i++) {
			await db.insert(auditEvents).values({
				teamId,
				action: 'document.create',
				resourceType: 'document',
				createdAt: at,
			});
		}
	}

	describe('formatting (pure)', () => {
		const base: AuditEvent = {
			id: '11111111-1111-1111-1111-111111111111',
			teamId: 't1',
			actorId: 'u1',
			action: 'auth.step_up',
			resourceType: 'user',
			resourceId: null,
			metadata: { factor: 'totp' },
			ipAddress: '203.0.113.5',
			userAgent: 'curl/8',
			correlationId: 'cid-1',
			outcome: 'success',
			severity: 'warning',
			createdAt: new Date('2026-05-31T12:00:00.000Z'),
			seq: 42,
		} as AuditEvent;

		it('eventToJson carries the key fields + ISO timestamp', () => {
			const j = eventToJson(base);
			expect(j).toMatchObject({
				id: base.id,
				seq: 42,
				action: 'auth.step_up',
				outcome: 'success',
				severity: 'warning',
				timestamp: '2026-05-31T12:00:00.000Z',
			});
		});

		it('formatSyslog maps severity→PRI (local0) and embeds the JSON', () => {
			const line = formatSyslog(base, 'host1');
			// facility 16*8 + warning(4) = 132
			expect(
				line.startsWith('<132>1 2026-05-31T12:00:00.000Z host1 orimora - auth.step_up - ')
			).toBe(true);
			expect(line).toContain('"action":"auth.step_up"');
		});

		it('critical maps to syslog severity 2 (PRI 130)', () => {
			expect(formatSyslog({ ...base, severity: 'critical' }, 'h').startsWith('<130>')).toBe(
				true
			);
		});
	});

	describe('readBatch', () => {
		it('returns events after the cursor in seq order, excluding too-recent rows', async () => {
			const db = getDb();
			const { team } = await seedTestTeam('axp-read', db);
			const start = await startFresh(db);
			await insertEvents(db, team.id, 3, 60_000); // old → visible
			await insertEvents(db, team.id, 1, 0); // just now → excluded by lag

			const rows = await readBatch(db, start, 100, 10);
			expect(rows.length).toBe(3);
			expect(rows.map((r) => r.seq)).toEqual(
				[...rows.map((r) => r.seq)].sort((a, b) => a - b)
			);
		});
	});

	describe('drainOnce', () => {
		it('delivers all events once and advances the cursor', async () => {
			const db = getDb();
			const { team } = await seedTestTeam('axp-drain', db);
			const start = await startFresh(db);
			await insertEvents(db, team.id, 5);

			const deliver = vi.fn(async () => {});
			const res = await drainOnce(db, deliver, { batchSize: 2, lagSeconds: 10 });

			expect(res.exported).toBe(5);
			expect(res.batches).toBe(3); // 2 + 2 + 1
			expect(await getCursor(db)).toBeGreaterThan(start);

			// Second run has nothing new.
			const res2 = await drainOnce(db, deliver, { batchSize: 2, lagSeconds: 10 });
			expect(res2.exported).toBe(0);
		});

		it('does NOT advance the cursor when delivery fails → replays the batch (outage recovery)', async () => {
			const db = getDb();
			const { team } = await seedTestTeam('axp-outage', db);
			const start = await startFresh(db);
			await insertEvents(db, team.id, 3);

			const failing = vi.fn(async () => {
				throw new Error('sink down');
			});
			await expect(drainOnce(db, failing, { batchSize: 10, lagSeconds: 10 })).rejects.toThrow(
				'sink down'
			);
			expect(await getCursor(db)).toBe(start); // unchanged → will retry

			// Sink recovers → the same batch is delivered.
			const ok = vi.fn(async () => {});
			const res = await drainOnce(db, ok, { batchSize: 10, lagSeconds: 10 });
			expect(res.exported).toBe(3);
			expect(ok).toHaveBeenCalledTimes(1);
		});
	});
});
