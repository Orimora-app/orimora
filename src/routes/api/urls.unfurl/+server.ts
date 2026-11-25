import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { unfurlUrl, UnfurlError } from '#lib/server/services/url-unfurl.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { z } from 'zod';

const bodySchema = z.object({
	url: z.string().url().max(2048),
});

// F-03-011 — outbound HTTP fetch on every call. The global API limit
// (100/min) is too generous: an editor pasting links in a tight loop should
// not be able to issue 100 SSRF-protected outbound fetches a minute.
// Fail-open: not a security-critical path; throttle is for resource fairness.
const UNFURL_RATE_LIMIT_MAX = 30;
const UNFURL_RATE_LIMIT_WINDOW_SEC = 60;

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const limit = await checkRateLimit(`unfurl:${user.id}`, {
		max: UNFURL_RATE_LIMIT_MAX,
		window: UNFURL_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Unfurl rate limit exceeded. Max ${UNFURL_RATE_LIMIT_MAX} requests per minute.`,
			429
		);
	}

	const raw = await parseBody(event);
	const parsed = bodySchema.safeParse(raw);
	if (!parsed.success) {
		return fail('Invalid body: { url: string }', 400);
	}

	try {
		const data = await unfurlUrl(parsed.data.url);
		return ok(data);
	} catch (e) {
		if (e instanceof UnfurlError) {
			return fail(
				e.message,
				e.code === 'HTTPS_ONLY' || e.code === 'HOST_NOT_ALLOWED' ? 400 : 422
			);
		}
		throw e;
	}
};
