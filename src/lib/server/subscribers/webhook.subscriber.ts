import type { Subscriber } from '#lib/server/event-bus.ts';
import type { WebhookEvent } from '#lib/server/db/schema/index.ts';
import {
	dispatchWebhookEventSafe,
	dispatchDebouncedDocumentUpdate,
} from '#lib/server/services/webhooks.ts';

/**
 * Maps AppEvent types to webhook dispatch calls.
 * `document.updated.debounced` routes to the debounced BullMQ path;
 * all other events dispatch immediately (fire-and-forget via BullMQ queue).
 */
export const webhookSubscriber: Subscriber = (event) => {
	switch (event.type) {
		case 'document.updated.debounced':
			dispatchDebouncedDocumentUpdate(
				event.db,
				event.teamId,
				event.documentId,
				event.actorId
			);
			break;

		case 'document.created':
		case 'document.updated':
		case 'document.deleted':
		case 'document.published':
		case 'collection.created':
		case 'collection.updated':
		case 'collection.deleted':
		case 'notification.created': {
			// Map AppEvent type to WebhookEvent — the internal debounced variant
			// is handled above, so every remaining type maps directly.
			const webhookEvent = event.type as WebhookEvent;
			dispatchWebhookEventSafe(
				event.db,
				event.teamId,
				webhookEvent,
				event.actorId,
				event.modelId,
				event.model
			);
			break;
		}

		default:
			// Exhaustiveness guard — TypeScript will error here if a new AppEvent
			// variant is added without a corresponding case.
			event satisfies never;
	}
};
