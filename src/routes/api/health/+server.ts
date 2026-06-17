import { json } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { getRedis } from '$lib/server/redis';
import type { RequestHandler } from './$types';

/**
 * Health-Check.
 *
 * - `database`: critical — failure ⇒ HTTP 503.
 * - `redis`:    non-critical — informational only, never downgrades HTTP
 *               status. We still call `PING` because it forces ioredis to
 *               establish the lazy TCP connection on first hit. This
 *               eliminates a fail-closed race that bit E2E in CI: the very
 *               first user-driven POST (login form) raced the ioredis
 *               handshake and got rejected with "Stream isn't writeable"
 *               before Redis was ready. Probing here as part of the boot
 *               readiness loop pre-warms the client.
 */
export const GET: RequestHandler = async ({ locals }) => {
	const checks: Record<string, 'ok' | 'error'> = {
		database: 'error',
		redis: 'error',
	};

	try {
		await locals.db.execute(sql`SELECT 1`);
		checks.database = 'ok';
	} catch {
		// database stays 'error'
	}

	try {
		await getRedis().ping();
		checks.redis = 'ok';
	} catch {
		// redis stays 'error' — informational only
	}

	// Only the critical checks gate the HTTP status. Redis being down is
	// recorded in the payload but does not flip the load-balancer-visible
	// state to 503.
	const criticalOk = checks.database === 'ok';

	return json(
		{
			status: criticalOk ? (checks.redis === 'ok' ? 'ok' : 'degraded') : 'down',
			checks,
			timestamp: new Date().toISOString(),
		},
		{ status: criticalOk ? 200 : 503 }
	);
};
