import { error, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, ok } from '$lib/server/api-helpers';
import { isWebPushConfigured } from '$lib/server/config';
import {
	registerSubscription,
	countSubscriptions,
	MAX_SUBSCRIPTIONS_PER_USER,
} from '$lib/server/services/web-push';
import { checkRateLimit } from '$lib/server/rate-limit';
import { logger } from '$lib/server/logger';

const SubscribeSchema = z.object({
	endpoint: z.string().url().max(2000),
	keys: z.object({
		p256dh: z.string().min(1).max(500),
		auth: z.string().min(1).max(500),
	}),
});

/**
 * F-21-001 — Allow-list of well-known browser push services. A logged-in
 * attacker can otherwise POST arbitrary HTTPS URLs and bloat the
 * `web_push_subscriptions` table arbitrarily (each row ~1.5 KB; `sendPush`
 * then iterates every row on each notification, multiplying the impact).
 *
 * The list covers all four major browser vendors as of 2026-05:
 *  - Chrome / Edge / Android / Chromium: `fcm.googleapis.com`
 *  - Firefox (desktop + mobile): `updates.push.services.mozilla.com`
 *  - Safari (iOS 16.4+ / macOS Ventura+): `web.push.apple.com`
 *
 * New vendor? Add the hostname here AFTER verifying the endpoint URL
 * format with their documentation. Do **not** loosen to a regex / suffix
 * match — push-service hostnames are short, stable, and exact-match keeps
 * the surface trivially auditable.
 */
const ALLOWED_PUSH_HOSTS: ReadonlySet<string> = new Set([
	'fcm.googleapis.com',
	'updates.push.services.mozilla.com',
	'web.push.apple.com',
]);

/**
 * F-21-001 — Rate-limit window. 10 subscribes per minute, fail-CLOSED on
 * Redis-down (same policy as auth-cost paths: better to reject a flaky
 * legitimate request than to leave the DoS surface unprotected during a
 * Redis blip). A real browser hits this endpoint once per device install,
 * so 10/min is generous.
 */
const SUBSCRIBE_RATE_LIMIT_MAX = 10;
const SUBSCRIBE_RATE_LIMIT_WINDOW_SEC = 60;

/**
 * Persists a browser-issued PushSubscription for the current user.
 * Idempotent on the endpoint URL: re-subscribing the same browser updates
 * the keys + ownership instead of creating duplicates.
 *
 * F-21-001 defense layers (all three must pass):
 *  1. Rate-limit per user (10/min, fail-closed)
 *  2. Endpoint hostname allow-list (only known browser push services)
 *  3. Per-user cap on total subscriptions (MAX_SUBSCRIPTIONS_PER_USER)
 *
 * F-21-006: user-agent truncated to 500 chars (HTTP-header-max can be 8 KB).
 */
export const POST: RequestHandler = async (event) => {
	if (!isWebPushConfigured()) {
		throw error(503, { message: 'Web Push is not configured on this server' });
	}

	const { user } = requireAuth(event);

	const rl = await checkRateLimit(`web-push:subscribe:${user.id}`, {
		max: SUBSCRIBE_RATE_LIMIT_MAX,
		window: SUBSCRIBE_RATE_LIMIT_WINDOW_SEC,
		failClosed: true,
	});
	if (!rl.allowed) {
		throw error(429, { message: 'Too many subscription attempts. Please wait a moment.' });
	}

	const json = await event.request.json().catch(() => null);
	const parsed = SubscribeSchema.safeParse(json);
	if (!parsed.success) {
		throw error(400, { message: 'Invalid subscription payload' });
	}

	// Endpoint allow-list check (after Zod so we get a valid URL).
	let endpointHost: string;
	try {
		endpointHost = new URL(parsed.data.endpoint).hostname;
	} catch {
		throw error(400, { message: 'Invalid endpoint URL' });
	}
	if (!ALLOWED_PUSH_HOSTS.has(endpointHost)) {
		logger.warn('web-push subscribe: rejected endpoint from non-allowlisted host', {
			userId: user.id,
			endpointHost,
		});
		throw error(400, { message: 'Unsupported push service' });
	}

	const existing = await countSubscriptions(event.locals.db, user.id);
	if (existing >= MAX_SUBSCRIPTIONS_PER_USER) {
		throw error(409, {
			message: 'Maximum push subscriptions reached. Disable one device first.',
		});
	}

	// F-21-006: truncate hostile UA-Headers (up to 8 KB by Node default).
	const userAgent = (event.request.headers.get('user-agent') ?? '').slice(0, 500) || null;

	await registerSubscription(event.locals.db, user.id, {
		endpoint: parsed.data.endpoint,
		keys: parsed.data.keys,
		userAgent,
	});

	return ok({ success: true });
};
