import type { RequestHandler } from '@sveltejs/kit';
import { error } from '@sveltejs/kit';
import { requireAuth, ok, fail } from '#lib/server/api-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { suggestMentionItems } from '#lib/server/services/mentions-suggest.ts';
import { z } from 'zod';

const querySchema = z.object({
	q: z.string().max(120).optional(),
});

/**
 * Per-user rate budget for the mention-suggest endpoint.
 *
 * Closes F-03-020: a logged-in attacker could iterate through every
 * 1–3 letter prefix of the team's name-space and exfiltrate the full
 * member list (incl. users they have no shared workspace with)
 * faster than the global `/api/*` 100/min limit could throttle them.
 * The endpoint is *typing-driven* — a human types maybe 10 chars in
 * a mention popover, so 30 req/min is roughly 3× the legitimate UX
 * ceiling and leaves room for editor key-jitter.
 *
 * Fail-OPEN on Redis-down: this is an information-quality concern,
 * not auth/cost. We do NOT want @-mention completion to break
 * cluster-wide if the limiter cache flaps. Defense-in-depth: the
 * global per-IP budget (100/min) still applies on top.
 */
const MENTIONS_RATE_LIMIT = { max: 30, window: 60 } as const;

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const rl = await checkRateLimit(`suggest-mentions:${user.id}`, MENTIONS_RATE_LIMIT);
	if (!rl.allowed) {
		throw error(429, 'Too many mention lookups — please slow down');
	}

	const parsed = querySchema.safeParse({
		q: event.url.searchParams.get('q') ?? undefined,
	});
	if (!parsed.success) {
		return fail('Invalid query parameters', 400);
	}
	const q = parsed.data.q ?? '';
	const items = await suggestMentionItems(event.locals.db, user.teamId, q, 14, {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});
	return ok({ items });
};
