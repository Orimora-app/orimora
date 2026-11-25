/**
 * Web Push channel — subscription registry + outbound push fan-out.
 *
 * The browser-side flow is:
 *   1. Service Worker calls `pushManager.subscribe({ userVisibleOnly: true,
 *      applicationServerKey: <vapid public key> })`
 *   2. The resulting `PushSubscription` JSON is POSTed to
 *      /api/notifications.web-push.subscribe → registerSubscription()
 *   3. notify() in notify.ts calls sendPush(userId, payload) which loops
 *      over all rows for that user and uses webpush.sendNotification().
 *
 * Failure handling matches the WebPush spec recommendation:
 *   - 404 / 410 Gone → subscription was permanently revoked, DELETE row
 *   - other errors   → keep row, write last_error_* for diagnostics
 */
import webpush from 'web-push';
import { eq, and } from 'drizzle-orm';
import { webPushSubscriptions } from '#lib/server/db/schema/index.ts';
import { config, isWebPushConfigured } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';

let vapidConfigured = false;

/**
 * Hard cap on the number of push subscriptions a single user can register.
 *
 * F-21-001: prevents a logged-in attacker from inflating the
 * `web_push_subscriptions` table with thousands of distinct (but
 * allow-listed) endpoint URLs. 25 is intentionally generous — a heavy
 * power-user might run Orimora across desktop + work-laptop + phone +
 * tablet + an installed PWA on each, plus duplicates from incognito
 * windows and OS-reinstalls that orphan old subscriptions. Hitting the
 * cap surfaces a "disable one first" UX hint via the subscribe endpoint.
 *
 * Re-evaluate if real-world support cases show legitimate users blocked
 * — but raise only after auditing whether stale-row cleanup (the 404/410
 * auto-prune path in `sendPush`) is actually running on those users.
 */
export const MAX_SUBSCRIPTIONS_PER_USER = 25;

/**
 * Lazy-configures the web-push library with the runtime VAPID keys. Calling
 * this multiple times is cheap and idempotent. Returns false when keys are
 * missing — callers should treat this as "channel disabled".
 */
function ensureVapid(): boolean {
	if (!isWebPushConfigured()) return false;
	if (vapidConfigured) return true;
	webpush.setVapidDetails(
		config.webPush.subject,
		config.webPush.publicKey,
		config.webPush.privateKey
	);
	vapidConfigured = true;
	return true;
}

export interface PushSubscriptionInput {
	endpoint: string;
	keys: { p256dh: string; auth: string };
	userAgent?: string | null;
}

export interface WebPushPayload {
	title: string;
	body: string;
	/** Deep-link opened on notification click */
	url?: string;
	/** Defaults to /favicon.svg */
	icon?: string;
	/** Optional grouping tag — same tag replaces previous notification */
	tag?: string;
	/** Optional dedupe key for analytics */
	notificationId?: string;
}

/**
 * Inserts (or refreshes) a Web Push subscription row for the given user.
 * The endpoint UNIQUE constraint guards against duplicates: if the same
 * browser re-subscribes (e.g. permission re-granted) we update the keys
 * and ownership instead of erroring out.
 */
export async function registerSubscription(
	db: Db,
	userId: string,
	input: PushSubscriptionInput
): Promise<void> {
	if (!input.endpoint || !input.keys?.p256dh || !input.keys?.auth) {
		throw new Error('Invalid push subscription payload');
	}

	await db
		.insert(webPushSubscriptions)
		.values({
			userId,
			endpoint: input.endpoint,
			p256dh: input.keys.p256dh,
			auth: input.keys.auth,
			userAgent: input.userAgent ?? null,
		})
		.onConflictDoUpdate({
			target: webPushSubscriptions.endpoint,
			set: {
				userId,
				p256dh: input.keys.p256dh,
				auth: input.keys.auth,
				userAgent: input.userAgent ?? null,
				lastErrorAt: null,
				lastErrorMessage: null,
			},
		});

	logger.info('web-push subscription registered', {
		userId,
		userAgent: input.userAgent ?? null,
	});
}

/**
 * Removes a single subscription by endpoint. Idempotent — a missing row is
 * not an error so the browser can call this on permission revocation
 * without race conditions.
 */
export async function unregisterSubscription(
	db: Db,
	userId: string,
	endpoint: string
): Promise<void> {
	await db
		.delete(webPushSubscriptions)
		.where(
			and(
				eq(webPushSubscriptions.userId, userId),
				eq(webPushSubscriptions.endpoint, endpoint)
			)
		);
}

/**
 * Counts a user's active subscriptions. Used by the settings UI to render
 * "X devices subscribed".
 */
export async function countSubscriptions(db: Db, userId: string): Promise<number> {
	const rows = await db
		.select({ id: webPushSubscriptions.id })
		.from(webPushSubscriptions)
		.where(eq(webPushSubscriptions.userId, userId));
	return rows.length;
}

/**
 * Sends a push payload to ALL of a user's subscribed browsers.
 * Returns the number of successfully delivered messages.
 *
 * Failures are handled per-subscription: 404/410 prune the row, transient
 * errors are logged. The function never throws – Web Push is best-effort
 * and notify() must keep the in-app + email path running even if push is
 * misconfigured.
 */
export async function sendPush(db: Db, userId: string, payload: WebPushPayload): Promise<number> {
	if (!ensureVapid()) return 0;

	const rows = await db
		.select()
		.from(webPushSubscriptions)
		.where(eq(webPushSubscriptions.userId, userId));

	if (rows.length === 0) return 0;

	const body = JSON.stringify(payload);
	let delivered = 0;

	for (const row of rows) {
		try {
			await webpush.sendNotification(
				{
					endpoint: row.endpoint,
					keys: { p256dh: row.p256dh, auth: row.auth },
				},
				body,
				{ TTL: 60 * 60 * 24 } // 24h — push services drop after this
			);
			delivered++;
			await db
				.update(webPushSubscriptions)
				.set({ lastUsedAt: new Date(), lastErrorAt: null, lastErrorMessage: null })
				.where(eq(webPushSubscriptions.id, row.id));
		} catch (err) {
			const status = (err as { statusCode?: number }).statusCode;
			const message = err instanceof Error ? err.message : String(err);

			if (status === 404 || status === 410) {
				await db.delete(webPushSubscriptions).where(eq(webPushSubscriptions.id, row.id));
				logger.info('web-push subscription pruned (gone)', { userId, status });
			} else {
				await db
					.update(webPushSubscriptions)
					.set({ lastErrorAt: new Date(), lastErrorMessage: message.slice(0, 500) })
					.where(eq(webPushSubscriptions.id, row.id));
				logger.warn('web-push delivery failed', { userId, status, message });
			}
		}
	}

	return delivered;
}
