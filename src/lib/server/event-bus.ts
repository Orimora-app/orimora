import { randomUUID } from 'crypto';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { logger } from '#lib/server/logger.ts';

/**
 * All domain events that flow through the EventBus.
 * Scoped to webhook-relevant events (Variant B: Bus only for external-subscriber domain).
 * Gamification and notification side-effects remain direct calls.
 *
 * `document.updated.debounced` is an internal variant that maps to the debounced
 * BullMQ delivery path — it does not correspond 1:1 to the `document.updated` WebhookEvent
 * but eventually produces one after the 5-minute idle window.
 */
export type AppEvent =
	| {
			type: 'document.created';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			type: 'document.updated';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			type: 'document.updated.debounced';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			documentId: string;
	  }
	| {
			type: 'document.deleted';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			type: 'document.published';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			type: 'collection.created';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			type: 'collection.updated';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			type: 'collection.deleted';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string;
			model: Record<string, unknown>;
	  }
	| {
			/**
			 * Emitted by notify() AFTER the in-app notification row is persisted.
			 * Bridges per-user notifications to external systems (n8n/Zapier/Make)
			 * via the existing outbound webhook plumbing. `actorId` may be empty
			 * for system-generated notifications.
			 */
			type: 'notification.created';
			db: DbOrTx;
			teamId: string;
			actorId: string;
			modelId: string; // notificationId
			model: Record<string, unknown>;
	  };

export type AppEventType = AppEvent['type'];
export type Subscriber = (event: AppEvent) => Promise<void> | void;

export interface EventBus {
	/**
	 * Emits an event to all registered subscribers.
	 * Fire-and-forget: subscribers run in parallel via Promise.allSettled.
	 * Individual subscriber failures are logged and do not affect each other.
	 */
	emit(event: AppEvent): void;

	/**
	 * Registers a named subscriber. Re-registration with the same name
	 * replaces the previous handler (idempotent — safe under Vite HMR).
	 */
	registerSubscriber(name: string, subscriber: Subscriber): void;

	/** Removes a named subscriber. */
	unregisterSubscriber(name: string): void;
}

/** Creates a fresh, isolated EventBus. Use this for tests. */
export function createBus(): EventBus {
	const registry = new Map<string, Subscriber>();
	let warnedEmptyRegistry = false;

	return {
		emit(event) {
			const correlationId = randomUUID();
			const handlers = [...registry.values()];

			// E-1 (audit/2026-06-29-gamification-events-notifications-audit.md): emitting
			// into a process with NO subscribers is silent data loss — outbound webhooks /
			// push / git-mirror never fire. This legitimately happens in the stdio-MCP
			// process (no subscribers registered there); until those write paths are
			// routed through the app via RPC, make the gap LOUD instead of invisible.
			// Warn once per process to flag the misconfiguration without log spam.
			if (handlers.length === 0 && !warnedEmptyRegistry) {
				warnedEmptyRegistry = true;
				logger.warn(
					'EventBus: event emitted with no subscribers registered (events dropped)',
					{
						eventType: event.type,
						teamId: event.teamId,
					}
				);
			}

			void Promise.allSettled(
				handlers.map(async (sub) => {
					try {
						await sub(event);
					} catch (err) {
						logger.error('EventBus subscriber error', {
							correlationId,
							eventType: event.type,
							teamId: event.teamId,
							error: err,
						});
					}
				})
			);
		},

		registerSubscriber(name, subscriber) {
			registry.set(name, subscriber);
			logger.info('EventBus: subscriber registered', { name });
		},

		unregisterSubscriber(name) {
			registry.delete(name);
			logger.info('EventBus: subscriber unregistered', { name });
		},
	};
}

/**
 * Process-global singleton bus, persisted on globalThis so Vite HMR module
 * re-evaluation does not create a second bus instance.
 */
const BUS_KEY = Symbol.for('orimora.event-bus');

function getOrCreateGlobalBus(): EventBus {
	const g = globalThis as Record<symbol, unknown>;
	if (!g[BUS_KEY]) {
		g[BUS_KEY] = createBus();
	}
	return g[BUS_KEY] as EventBus;
}

export const bus = getOrCreateGlobalBus();
