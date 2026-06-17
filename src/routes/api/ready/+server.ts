import { json } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { getRedis } from '$lib/server/redis';
import type { RequestHandler } from './$types';

/**
 * Readiness probe (E1.7).
 *
 * Answers "can this instance serve real traffic right now?" — both the database
 * AND Redis must be reachable, since sessions, rate-limiting and queueing all
 * depend on them. Any failure returns HTTP 503 so the load balancer / orchestrator
 * stops routing to this instance until it recovers. Liveness (`/api/live`) is
 * deliberately separate so a dependency blip drains traffic without restarting
 * the process.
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
		// redis stays 'error'
	}

	const ready = checks.database === 'ok' && checks.redis === 'ok';
	return json(
		{
			status: ready ? 'ready' : 'not_ready',
			checks,
			timestamp: new Date().toISOString(),
		},
		{ status: ready ? 200 : 503 }
	);
};
