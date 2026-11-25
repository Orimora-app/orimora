import type { RequestHandler } from '@sveltejs/kit';
import { ok } from '#lib/server/api-helpers.ts';
import { config, isWebPushConfigured } from '#lib/server/config.ts';

/**
 * Returns the VAPID public key the browser needs to create a Push
 * subscription. Public information by design (RFC 8292 §3.4) — no auth
 * required, otherwise installable PWA frontends couldn't bootstrap the
 * subscription before the user logs in.
 *
 * `enabled: false` lets the client gracefully hide the toggle when the
 * server-side keys are missing instead of throwing.
 */
export const GET: RequestHandler = async () => {
	if (!isWebPushConfigured()) {
		return ok({ enabled: false, publicKey: null });
	}
	return ok({ enabled: true, publicKey: config.webPush.publicKey });
};
