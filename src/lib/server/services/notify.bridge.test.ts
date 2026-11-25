import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createWebhook } from './webhooks';
import { notify } from './notify';
import { queueWebhookDelivery } from '#lib/server/queues/index.ts';
import { bus } from '#lib/server/event-bus.ts';
import { webhookSubscriber } from '#lib/server/subscribers/webhook.subscriber.ts';

/**
 * Bridge: notify() emits `notification.created` on the EventBus, the
 * webhook subscriber maps it to dispatchWebhookEventSafe, which fans out
 * to all webhooks subscribed to that event. We mock the BullMQ queue and
 * the email queue, then verify the queueWebhookDelivery was called with
 * the expected payload shape.
 */
vi.mock('#lib/server/queues/index.ts', () => ({
	queueWebhookDelivery: vi.fn().mockResolvedValue(undefined),
	queueEmail: vi.fn().mockResolvedValue(undefined),
}));

describe('notify() → webhook bridge (notification.created)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let recipientId: string;

	const busEvents: unknown[] = [];

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('notify-bridge-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
		// Reuse the seeded user as recipient — both share the same team.
		recipientId = user.id;

		// hooks.server.ts is not loaded under vitest — register the subscriber
		// manually so bus.emit('notification.created') reaches the dispatcher.
		bus.registerSubscriber('webhook', webhookSubscriber);
		bus.registerSubscriber('test-spy', (e) => {
			busEvents.push(e);
		});
	});

	afterAll(async () => {
		bus.unregisterSubscriber('webhook');
		bus.unregisterSubscriber('test-spy');
	});

	beforeEach(() => {
		vi.mocked(queueWebhookDelivery).mockClear();
		busEvents.length = 0;
	});

	it('does not queue a webhook when no subscriber listens to notification.created', async () => {
		const db = getDb();

		await notify(db, {
			userId: recipientId,
			teamId,
			template: {
				type: 'document_updated',
				actorLabel: 'Tester',
				documentTitle: 'Test doc',
			},
			actorId: userId,
		});

		// EventBus subscribers run via Promise.allSettled — wait one tick for them to flush.
		await new Promise((r) => setTimeout(r, 50));

		// notify() must have emitted the event regardless of subscribers.
		expect(busEvents).toContainEqual(
			expect.objectContaining({ type: 'notification.created', teamId })
		);
		// But no webhook is subscribed, so no delivery is queued.
		expect(queueWebhookDelivery).not.toHaveBeenCalled();
	});

	it('forwards notification.created payload to subscribed webhooks', async () => {
		const db = getDb();

		const wh = await createWebhook(db, teamId, userId, {
			name: 'n8n bridge',
			url: 'https://example.com/n8n',
			events: ['notification.created'],
		});

		// notifications.entity_id is a real UUID column — pass a valid v4
		// UUID literal so createNotification doesn't reject before bus.emit.
		const commentId = '11111111-1111-4111-8111-111111111111';

		// Use document_updated — broadly compatible with the test DB enum.
		// (Some envs lag behind newer enum variants like comment_reply.)
		await notify(db, {
			userId: recipientId,
			teamId,
			template: {
				type: 'document_updated',
				actorLabel: 'Lisa',
				documentTitle: 'Quarterly report',
			},
			entityId: commentId,
			entityType: 'document',
			actorId: userId,
			url: '/doc/abc',
		});

		// EventBus is fire-and-forget; the dispatch chain is:
		//   notify → bus.emit → Promise.allSettled → subscriber → dispatchWebhookEventSafe
		//   → dispatchWebhookEvent → await import('#lib/server/queues/index.ts') → queueWebhookDelivery.
		// Give the microtask + dynamic-import a comfortable window.
		await new Promise((r) => setTimeout(r, 200));

		// Diagnostic: confirm the bus actually received notification.created.
		// If this fails, notify() never reached bus.emit (e.g. createNotification
		// returned null due to suppressed prefs).
		expect(busEvents).toContainEqual(
			expect.objectContaining({ type: 'notification.created', teamId })
		);

		expect(queueWebhookDelivery).toHaveBeenCalledTimes(1);
		const call = vi.mocked(queueWebhookDelivery).mock.calls[0]!;
		expect(call[0]).toBe(wh.id);
		expect(call[1]).toBe('https://example.com/n8n');
		// A3-M-25: secret no longer enqueued. Args are now (id, url, teamId, payload).
		expect(call[2]).toBe(teamId);
		expect(call[3]).toMatchObject({
			event: 'notification.created',
			actorId: userId,
			webhookSubscriptionId: wh.id,
		});

		const model = (call[3] as { payload: { model: Record<string, unknown> } }).payload.model;
		expect(model).toMatchObject({
			userId: recipientId,
			teamId,
			notificationType: 'document_updated',
			entityId: commentId,
			entityType: 'document',
			actorId: userId,
		});
		// Body is rendered from the template — assert it contains both
		// substituted params, independent of the localised wording.
		expect(typeof model.body).toBe('string');
		expect(model.body as string).toContain('Lisa');
		expect(model.body as string).toContain('Quarterly report');
		// `url` is rewritten to absolute by toAbsoluteAppUrl — accept either form.
		expect(model.url).toEqual(expect.stringMatching(/\/doc\/abc$/));
	});
});
