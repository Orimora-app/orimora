import { describe, it, expect, afterEach } from 'vitest';
import type { Redis } from 'ioredis';
import { __setRedisForTests } from '#lib/server/redis.ts';
import { GET as readyGet } from './+server';
import { GET as liveGet } from '../live/+server';

/** Minimal RequestEvent stub carrying a fake `locals.db`. */
function event(dbOk: boolean) {
	return {
		locals: {
			db: {
				execute: dbOk
					? async () => ({ rows: [] })
					: async () => {
							throw new Error('db down');
						},
			},
		},
	} as never;
}

function fakeRedis(ok: boolean): Redis {
	return {
		ping: ok
			? async () => 'PONG'
			: async () => {
					throw new Error('redis down');
				},
	} as unknown as Redis;
}

describe('health probes (E1.7)', () => {
	afterEach(() => __setRedisForTests(null));

	it('/api/live is always 200 and touches no dependency', async () => {
		const res = await liveGet({} as never);
		expect(res.status).toBe(200);
		expect((await res.json()).status).toBe('alive');
	});

	it('/api/ready is 200 when DB and Redis are both up', async () => {
		__setRedisForTests(fakeRedis(true));
		const res = await readyGet(event(true));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.status).toBe('ready');
		expect(body.checks).toEqual({ database: 'ok', redis: 'ok' });
	});

	it('/api/ready is 503 when the database is down', async () => {
		__setRedisForTests(fakeRedis(true));
		const res = await readyGet(event(false));
		expect(res.status).toBe(503);
		const body = await res.json();
		expect(body.status).toBe('not_ready');
		expect(body.checks.database).toBe('error');
	});

	it('/api/ready is 503 when Redis is down', async () => {
		__setRedisForTests(fakeRedis(false));
		const res = await readyGet(event(true));
		expect(res.status).toBe(503);
		const body = await res.json();
		expect(body.checks.redis).toBe('error');
	});
});
