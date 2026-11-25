import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createWebhook, dispatchWebhookEvent, toggleWebhook } from './webhooks';
import { queueWebhookDelivery } from '#lib/server/queues/index.ts';

vi.mock('#lib/server/queues/index.ts', () => ({
	queueWebhookDelivery: vi.fn().mockResolvedValue(undefined),
}));

// SSRF guard performs real DNS lookups; stub for synthetic test URLs.
vi.mock('#lib/server/utils/ssrf.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/utils/ssrf.ts')>(
		'#lib/server/utils/ssrf.ts'
	);
	return {
		...actual,
		validateWebhookUrl: vi.fn().mockResolvedValue(undefined),
	};
});

describe('dispatchWebhookEvent', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('wh-dispatch-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	beforeEach(() => {
		vi.mocked(queueWebhookDelivery).mockClear();
	});

	const MODEL = { id: 'doc-1', title: 'Test Doc' };

	it('does not queue when no webhook is subscribed to the event', async () => {
		const db = getDb();
		await dispatchWebhookEvent(db, teamId, 'document.created', userId, 'doc-1', MODEL);
		expect(queueWebhookDelivery).not.toHaveBeenCalled();
	});

	it('queues delivery for each enabled webhook subscribed to the event', async () => {
		const db = getDb();
		const wh = await createWebhook(db, teamId, userId, {
			name: 'Dispatch test',
			url: 'https://example.com/webhook',
			events: ['document.created', 'document.updated'],
		});

		await dispatchWebhookEvent(db, teamId, 'document.created', userId, 'doc-new', MODEL);

		expect(queueWebhookDelivery).toHaveBeenCalledTimes(1);
		const call = vi.mocked(queueWebhookDelivery).mock.calls[0]!;
		expect(call[0]).toBe(wh.id);
		expect(call[1]).toBe('https://example.com/webhook');
		// A3-M-25: the signing secret is no longer enqueued — the worker resolves
		// it from the DB at delivery time. Args are now (id, url, teamId, payload).
		expect(call[2]).toBe(teamId);
		expect(call[3]).toMatchObject({
			event: 'document.created',
			actorId: userId,
			webhookSubscriptionId: wh.id,
			payload: { id: 'doc-new', model: MODEL },
		});
		expect(typeof call[3].id).toBe('string');
		expect(typeof call[3].createdAt).toBe('string');
	});

	it('skips disabled webhooks', async () => {
		const db = getDb();
		const wh = await createWebhook(db, teamId, userId, {
			name: 'Disabled hook',
			url: 'https://disabled.example.com/h',
			events: ['collection.created'],
		});
		await toggleWebhook(db, wh.id, teamId, false);

		await dispatchWebhookEvent(db, teamId, 'collection.created', userId, 'c-1', { id: 'c-1' });
		expect(queueWebhookDelivery).not.toHaveBeenCalled();
	});
});
