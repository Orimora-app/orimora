import type { Subscriber } from '#lib/server/event-bus.ts';
import { and, eq } from 'drizzle-orm';
import { pushAutoSends } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * "Senden an" (Mechanik B) auto-on-publish: on every `document.published` event,
 * enqueue a push for each endpoint the document opted into (`push_auto_sends`).
 * Fires on EVERY publish (re-publish included) — idempotency is the receiver's
 * job via `delivery_id` + `updated_at` (design-send-to.md §11). Fire-and-forget:
 * a failure here must never block the publish.
 */
export const pushAutoSendSubscriber: Subscriber = (event) => {
	if (event.type !== 'document.published') return;
	const { db, teamId, modelId: documentId } = event;

	void (async () => {
		try {
			const optIns = await db
				.select({ endpointId: pushAutoSends.endpointId })
				.from(pushAutoSends)
				.where(
					and(eq(pushAutoSends.teamId, teamId), eq(pushAutoSends.documentId, documentId))
				);
			if (optIns.length === 0) return;

			const { queuePushDelivery } = await import('#lib/server/queues/index.ts');
			for (const { endpointId } of optIns) {
				await queuePushDelivery({
					endpointId,
					documentId,
					teamId,
					trigger: 'auto_publish',
				});
			}
		} catch (err) {
			logger.error('push auto-send dispatch failed', { documentId, teamId, error: err });
		}
	})();
};
