/**
 * P0-6 (audit 2026-06-19): a DB fault while writing the webhook delivery record
 * was only `logger.error`-logged, never escalated to the error tracker, so the
 * lost audit record was invisible to ops. `_executeDelivery` is dependency-
 * injected (db + deliver/headers fns), so we drive it with a throwing db stub
 * and observe the process-wide tracker via its globalThis seam.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { _executeDelivery } from './index';
import type { WebhookPayload } from '../services/webhooks';

const TRACKER_KEY = Symbol.for('orimora.observability.errorTracker');

type Captured = { error: unknown; ctx: Record<string, unknown> | undefined };

describe('_executeDelivery — escalates delivery-record DB failures (P0-6)', () => {
	let captured: Captured[];
	let previous: unknown;

	beforeEach(() => {
		captured = [];
		const g = globalThis as Record<symbol, unknown>;
		previous = g[TRACKER_KEY];
		g[TRACKER_KEY] = {
			enabled: true,
			captureException: (error: unknown, ctx?: Record<string, unknown>) =>
				captured.push({ error, ctx }),
			captureMessage: () => {},
		};
	});

	afterEach(() => {
		(globalThis as Record<symbol, unknown>)[TRACKER_KEY] = previous;
	});

	const payload = {
		id: '00000000-0000-4000-8000-000000000001',
		actorId: '00000000-0000-4000-8000-000000000002',
		webhookSubscriptionId: '00000000-0000-4000-8000-000000000003',
		createdAt: '2026-06-19T00:00:00.000Z',
		event: 'document.created',
		data: {},
	} as unknown as WebhookPayload;

	const deliverOk = (async () => ({
		success: true,
		responseStatus: 200,
		responseBody: '',
		responseHeaders: {},
		durationMs: 1,
	})) as never;
	const buildHeaders = (() => ({})) as never;

	it('reports to the tracker when the delivery-record INSERT fails', async () => {
		const throwingDb = {
			insert: () => ({
				values: () => ({ returning: () => Promise.reject(new Error('db down')) }),
			}),
			// success path stamps lastDeliveryAt — keep it chainable + resolving.
			update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
		} as never;

		await _executeDelivery(
			throwingDb,
			'wh-1',
			'team-1',
			'https://example.com/hook',
			'secret',
			payload,
			deliverOk,
			buildHeaders
		);

		const dbCapture = captured.find(
			(c) => (c.ctx?.tags as Record<string, unknown> | undefined)?.subsystem === 'db'
		);
		expect(dbCapture).toBeDefined();
		const ctx = dbCapture!.ctx ?? {};
		const tags = (ctx.tags ?? {}) as Record<string, unknown>;
		expect(tags.stage).toBe('create_record');
		expect(ctx.transaction).toBe('webhook.delivery');
		expect((dbCapture!.error as Error).message).toBe('db down');
	});
});
