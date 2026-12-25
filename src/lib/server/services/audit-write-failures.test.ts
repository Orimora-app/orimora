/**
 * S0-7: audit writes that fail are counted, not only logged.
 * Runs against the real Redis configured in REDIS_URL.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Redis from 'ioredis';
import { getRedis, __setRedisForTests } from '#lib/server/redis.ts';
import { logger } from '#lib/server/logger.ts';
import { renderMetrics } from '#lib/server/observability/metrics.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { auditBestEffort } from './audit';
import {
	AUDIT_WRITE_FAILURE_RETENTION_DAYS,
	getAuditWriteFailures,
	recordAuditWriteFailure,
} from './audit-write-failures';

const SECONDS_PER_DAY = 86_400;

describe('audit write failures (S0-7)', () => {
	let teams: string[] = [];
	const teamOf = () => {
		const id = crypto.randomUUID();
		teams.push(id);
		return id;
	};

	beforeEach(async () => {
		// ioredis runs without an offline queue: wait until it answers.
		const deadline = Date.now() + 2000;
		while (Date.now() < deadline) {
			try {
				await getRedis().ping();
				return;
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		if (teams.length > 0)
			await getRedis().del(...teams.map((id) => `audit:write-failures:${id}`));
		teams = [];
	});

	it('should report nothing for a team without failures', async () => {
		expect(await getAuditWriteFailures(teamOf())).toBeNull();
	});

	it('should count each failure and keep the first and the last time', async () => {
		const teamId = teamOf();

		await recordAuditWriteFailure(teamId, 'document.update', new Error('first'));
		const afterOne = await getAuditWriteFailures(teamId);
		await new Promise((resolve) => setTimeout(resolve, 5));
		await recordAuditWriteFailure(teamId, 'document.delete', new Error('second'));
		const afterTwo = await getAuditWriteFailures(teamId);

		expect(afterOne?.count).toBe(1);
		expect(afterTwo?.count).toBe(2);
		expect(afterTwo?.firstAt).toEqual(afterOne?.firstAt);
		expect(afterTwo!.lastAt.getTime()).toBeGreaterThan(afterOne!.lastAt.getTime());
	});

	it('should let the count expire after the retention window', async () => {
		const teamId = teamOf();

		await recordAuditWriteFailure(teamId, 'document.update', new Error('x'));

		const ttl = await getRedis().ttl(`audit:write-failures:${teamId}`);
		expect(ttl).toBeGreaterThan(0);
		expect(ttl).toBeLessThanOrEqual(AUDIT_WRITE_FAILURE_RETENTION_DAYS * SECONDS_PER_DAY);
	});

	it('should keep one team from seeing the failures of another', async () => {
		const teamId = teamOf();

		await recordAuditWriteFailure(teamId, 'document.update', new Error('x'));

		expect(await getAuditWriteFailures(teamOf())).toBeNull();
	});

	it('should count the failure as a metric by action', async () => {
		const teamId = teamOf();

		await recordAuditWriteFailure(teamId, 'api_key.revoke', new Error('x'));

		const { body } = await renderMetrics();
		expect(body).toMatch(/audit_write_failures_total\{action="api_key\.revoke"\} [1-9]/);
	});

	it('should log the error code only, never the failed query', async () => {
		const teamId = teamOf();
		const warn = vi.spyOn(logger, 'warn');
		const failure = Object.assign(
			new Error('Failed query: insert into "audit_events" params: 203.0.113.7,Mozilla'),
			{ code: '57014' }
		);

		await recordAuditWriteFailure(teamId, 'document.update', failure);

		const logged = JSON.stringify(warn.mock.calls);
		expect(logged).toContain('57014');
		expect(logged).not.toContain('203.0.113.7');
		expect(logged).not.toContain('Failed query');
	});

	it('should log the message of an error that is not a query error', async () => {
		const warn = vi.spyOn(logger, 'warn');

		await recordAuditWriteFailure(
			teamOf(),
			'document.update',
			new TypeError('x is not a function')
		);

		expect(JSON.stringify(warn.mock.calls)).toContain('x is not a function');
	});

	it('should give up on a Redis that does not answer instead of holding the request', async () => {
		const real = getRedis();
		const stalled = {
			multi: () => {
				const chain = {
					hincrby: () => chain,
					hsetnx: () => chain,
					hset: () => chain,
					expire: () => chain,
					exec: () => new Promise(() => {}),
				};
				return chain;
			},
			hgetall: () => new Promise(() => {}),
		} as unknown as Redis;
		__setRedisForTests(stalled);
		try {
			const started = Date.now();
			await recordAuditWriteFailure(crypto.randomUUID(), 'document.update', new Error('x'));
			expect(await getAuditWriteFailures(crypto.randomUUID())).toBeNull();
			expect(Date.now() - started).toBeLessThan(2000);
		} finally {
			__setRedisForTests(real);
		}
	});

	it('should swallow and count a failed best-effort audit write', async () => {
		const teamId = teamOf();
		const brokenDb = {
			insert: () => {
				throw Object.assign(new Error('connection lost'), { code: '08006' });
			},
		} as unknown as DbOrTx;

		await expect(
			auditBestEffort(brokenDb, {
				teamId,
				actorId: null,
				action: 'document.update',
				resourceType: 'document',
			})
		).resolves.toBeUndefined();

		expect((await getAuditWriteFailures(teamId))?.count).toBe(1);
	});

	describe('without Redis', () => {
		it('should neither throw when counting nor when reading', async () => {
			const real = getRedis();
			const broken = new Redis('redis://127.0.0.1:1', {
				enableOfflineQueue: false,
				maxRetriesPerRequest: 0,
				retryStrategy: () => null,
				lazyConnect: true,
			});
			broken.on('error', () => {});
			__setRedisForTests(broken);
			try {
				await expect(
					recordAuditWriteFailure(teamOf(), 'document.update', new Error('x'))
				).resolves.toBeUndefined();
				expect(await getAuditWriteFailures(teamOf())).toBeNull();
			} finally {
				__setRedisForTests(real);
			}
		});
	});
});
