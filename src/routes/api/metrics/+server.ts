import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from './$types';
import { config } from '#lib/server/config.ts';
import { renderMetrics } from '#lib/server/observability/metrics.ts';

/** Constant-time bearer-token comparison (mirrors the cron endpoint). */
function tokenMatches(provided: string, expected: string): boolean {
	if (!expected) return false;
	const a = Buffer.from(provided);
	const b = Buffer.from(expected);
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

/**
 * Prometheus metrics endpoint (E4.2). Disabled unless `METRICS_TOKEN` is set;
 * then requires `Authorization: Bearer <METRICS_TOKEN>`. Never cached.
 */
export const GET: RequestHandler = async ({ request }) => {
	if (!config.metricsToken) {
		return new Response('Metrics are not enabled.', { status: 404 });
	}
	const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/, '');
	if (!tokenMatches(token, config.metricsToken)) {
		return new Response('Unauthorized', { status: 401 });
	}
	const { body, contentType } = await renderMetrics();
	return new Response(body, {
		headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
	});
};
