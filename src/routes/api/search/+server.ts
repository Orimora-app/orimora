import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, fail, parseQuery } from '#lib/server/api-helpers.ts';
import { searchDocuments } from '#lib/server/services/search.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { z } from 'zod';

const SEARCH_RESULTS_LIMIT = 10;

// F-03-011 — full-text search hits Postgres FTS plus per-row ACL checks.
// Generous bucket (UI auto-suggest fires per keystroke) but still bounded.
const SEARCH_RATE_LIMIT_MAX = 60;
const SEARCH_RATE_LIMIT_WINDOW_SEC = 60;

const querySchema = z.object({
	q: z.string().max(500).default(''),
	collectionId: z.string().uuid().optional(),
	tag: z.string().max(100).optional(),
	status: z.enum(['published', 'draft']).optional(),
});

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const { q, collectionId, tag: tagName, status } = parseQuery(event, querySchema);

	if (!q.trim() && !tagName && !collectionId && !status) return ok([]);

	const limit = await checkRateLimit(`search:${user.id}`, {
		max: SEARCH_RATE_LIMIT_MAX,
		window: SEARCH_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Search rate limit exceeded. Max ${SEARCH_RATE_LIMIT_MAX} requests per minute.`,
			429
		);
	}

	try {
		const results = await searchDocuments(event.locals.db, user.teamId, q, {
			collectionId,
			tagName,
			status,
			limit: SEARCH_RESULTS_LIMIT,
			access: {
				userId: user.id,
				teamId: user.teamId,
				isSystemAdmin: user.isSystemAdmin ?? false,
			},
		});
		return ok(results);
	} catch (err) {
		// H-1: search is a hot DB path with no mapAppError boundary — escalate so a
		// Postgres FTS outage is visible to ops instead of only logged.
		logger.error('Search failed', { error: err instanceof Error ? err.message : String(err) });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'search',
			tags: { subsystem: 'db' },
		});
		return fail('Search failed', 500);
	}
};
