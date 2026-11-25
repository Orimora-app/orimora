import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { validateWebhookUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';
import {
	createWebhook,
	listWebhooks,
	deleteWebhook,
	toggleWebhook,
	signPayload,
	deliverWebhook,
	buildRequestHeaders,
} from './webhooks';

// SSRF guard performs real DNS lookups. Tests use synthetic *.example.com URLs
// that do not resolve, so we stub the validator to a no-op by default and
// override per-test where the SSRF behaviour itself is under test.
vi.mock('#lib/server/utils/ssrf.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/utils/ssrf.ts')>(
		'#lib/server/utils/ssrf.ts'
	);
	return {
		...actual,
		validateWebhookUrl: vi.fn().mockResolvedValue(undefined),
	};
});

// `safeOutboundFetch` is the new outbound wrapper used by `deliverWebhook`.
// It would otherwise try real DNS + undici TCP for every test URL. Mock here
// so each `deliverWebhook` test can pre-program a Response or rejection.
vi.mock('#lib/server/utils/safe-outbound-fetch.ts', () => ({
	safeOutboundFetch: vi.fn(),
}));

describe('Webhooks Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('webhooks-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	describe('signPayload', () => {
		it('produces deterministic signature for same inputs', () => {
			const ts = 1700000000;
			const body = '{"event":"test"}';
			const sig1 = signPayload('secret123', ts, body);
			const sig2 = signPayload('secret123', ts, body);
			expect(sig1).toBe(sig2);
			expect(sig1).toMatch(/^t=\d+,v=[0-9a-f]{64}$/);
		});

		it('changes signature when timestamp changes', () => {
			const sig1 = signPayload('secret', 1000, 'body');
			const sig2 = signPayload('secret', 1001, 'body');
			expect(sig1).not.toBe(sig2);
		});

		it('changes signature when secret changes', () => {
			const sig1 = signPayload('secret1', 1000, 'body');
			const sig2 = signPayload('secret2', 1000, 'body');
			expect(sig1).not.toBe(sig2);
		});
	});

	describe('createWebhook', () => {
		it('creates a webhook with a random secret', async () => {
			const db = getDb();
			const wh = await createWebhook(db, teamId, userId, {
				name: 'My Hook',
				url: 'https://example.com/hook',
				events: ['document.created'],
			});
			expect(wh.id).toBeDefined();
			expect(wh.secret).toMatch(/^[0-9a-f]{64}$/);
			expect(wh.name).toBe('My Hook');
		});
	});

	describe('listWebhooks', () => {
		it('returns webhooks for the team with parsed events array', async () => {
			const db = getDb();
			await createWebhook(db, teamId, userId, {
				name: 'Hook A',
				url: 'https://a.example.com',
				events: ['document.updated', 'collection.created'],
			});
			const hooks = await listWebhooks(db, teamId);
			expect(hooks.length).toBeGreaterThanOrEqual(1);
			const hook = hooks.find((h) => h.name === 'Hook A');
			expect(hook?.events).toContain('document.updated');
			expect(hook?.events).toContain('collection.created');
		});
	});

	describe('toggleWebhook', () => {
		it('disables a webhook', async () => {
			const db = getDb();
			const wh = await createWebhook(db, teamId, userId, {
				name: 'Toggle Me',
				url: 'https://toggle.example.com',
				events: ['document.deleted'],
			});
			const toggled = await toggleWebhook(db, wh.id, teamId, false);
			expect(toggled).toBe(true);
			const hooks = await listWebhooks(db, teamId);
			const found = hooks.find((h) => h.id === wh.id);
			expect(found?.enabled).toBe(false);
		});
	});

	describe('deleteWebhook', () => {
		it('deletes an existing webhook', async () => {
			const db = getDb();
			const wh = await createWebhook(db, teamId, userId, {
				name: 'Delete Me',
				url: 'https://delete.example.com',
				events: ['document.published'],
			});
			const deleted = await deleteWebhook(db, wh.id, teamId);
			expect(deleted).toBe(true);
			const hooks = await listWebhooks(db, teamId);
			expect(hooks.find((h) => h.id === wh.id)).toBeUndefined();
		});

		it('returns false for a non-existent webhook', async () => {
			const db = getDb();
			expect(await deleteWebhook(db, '00000000-0000-0000-0000-000000000000', teamId)).toBe(
				false
			);
		});
	});

	describe('SSRF protection', () => {
		afterEach(() => {
			vi.mocked(validateWebhookUrl).mockReset();
			vi.mocked(validateWebhookUrl).mockResolvedValue(undefined);
		});

		it('createWebhook calls validateWebhookUrl with the configured URL', async () => {
			const db = getDb();
			await createWebhook(db, teamId, userId, {
				name: 'SSRF Spy',
				url: 'https://hooks.example.com/spy',
				events: ['document.created'],
			});
			expect(validateWebhookUrl).toHaveBeenCalledWith('https://hooks.example.com/spy');
		});

		it('createWebhook rejects URLs that fail SSRF validation', async () => {
			const db = getDb();
			vi.mocked(validateWebhookUrl).mockRejectedValueOnce(
				new SsrfError('PRIVATE_IP', 'resolves to private address: 10.0.0.1')
			);
			await expect(
				createWebhook(db, teamId, userId, {
					name: 'SSRF Block',
					url: 'https://internal.example.com/hook',
					events: ['document.created'],
				})
			).rejects.toBeInstanceOf(SsrfError);
		});

		it('deliverWebhook returns failure result tagged "SSRF blocked" when the outbound wrapper rejects', async () => {
			// safeOutboundFetch internally runs the SSRF gate; we simulate the
			// rejection here. The legacy "fetch was never called" assertion is
			// no longer meaningful (the wrapper owns the fetch) so we focus on
			// the user-visible contract: failure result + clear message.
			vi.mocked(safeOutboundFetch).mockRejectedValueOnce(
				new SsrfError('DISALLOWED_HOST', 'targets cloud metadata endpoint')
			);

			const payload = {
				id: '00000000-0000-0000-0000-00000000000a',
				actorId: '00000000-0000-0000-0000-00000000000b',
				webhookSubscriptionId: '00000000-0000-0000-0000-00000000000c',
				createdAt: '2026-04-10T12:00:00.000Z',
				event: 'document.created' as const,
				payload: { id: 'doc-1', model: { id: 'doc-1', title: 'Test' } },
			};
			const body = JSON.stringify(payload);
			const headers = buildRequestHeaders('s', payload, body);

			const result = await deliverWebhook(
				'http://169.254.169.254/latest/meta-data/',
				body,
				headers,
				payload.event
			);

			expect(result.success).toBe(false);
			expect(result.responseStatus).toBeNull();
			expect(result.responseBody).toContain('SSRF blocked');
		});
	});

	describe('deliverWebhook', () => {
		afterEach(() => {
			vi.mocked(safeOutboundFetch).mockReset();
		});

		const makePayload = (
			event: 'document.created' | 'document.updated' | 'document.deleted'
		) => ({
			id: '00000000-0000-0000-0000-000000000001',
			actorId: '00000000-0000-0000-0000-000000000002',
			webhookSubscriptionId: '00000000-0000-0000-0000-000000000003',
			createdAt: '2026-04-10T12:00:00.000Z',
			event,
			payload: { id: 'doc-1', model: { id: 'doc-1', title: 'Test' } },
		});

		// Helper: pre-program the safeOutboundFetch result with a Response.
		// Captures the init args so we can assert headers.
		function mockFetchResponse(response: Response): {
			capturedHeaders: () => Record<string, string> | undefined;
		} {
			let captured: Record<string, string> | undefined;
			vi.mocked(safeOutboundFetch).mockImplementationOnce(async (url, opts) => {
				const h = opts?.init?.headers as Record<string, string> | undefined;
				captured = h;
				return {
					response,
					validatedUrl: new URL(url),
					resolvedIps: ['8.8.8.8'],
				};
			});
			return { capturedHeaders: () => captured };
		}

		it('returns true on 2xx and sends X-Orimora-Signature with timestamp', async () => {
			const secret = 'test-secret';
			const payload = makePayload('document.created');
			const body = JSON.stringify(payload);
			const headers = buildRequestHeaders(secret, payload, body);
			const { capturedHeaders } = mockFetchResponse(new Response('ok', { status: 200 }));

			const result = await deliverWebhook(
				'https://hooks.example.com/r',
				body,
				headers,
				payload.event
			);
			expect(result.success).toBe(true);
			expect(result.responseStatus).toBe(200);
			expect(result.durationMs).toBeGreaterThanOrEqual(0);
			const captured = capturedHeaders();
			expect(captured?.['X-Orimora-Signature']).toMatch(/^t=\d+,v=[0-9a-f]{64}$/);
			expect(captured?.['X-Orimora-Event']).toBe('document.created');
		});

		it('returns success=false on non-2xx response', async () => {
			mockFetchResponse(new Response('error', { status: 502 }));
			const p = makePayload('document.updated');
			const b = JSON.stringify(p);
			const result = await deliverWebhook(
				'https://hooks.example.com/r',
				b,
				buildRequestHeaders('s', p, b),
				p.event
			);
			expect(result.success).toBe(false);
			expect(result.responseStatus).toBe(502);
			expect(result.responseBody).toBe('error');
		});

		it('returns success=false when the outbound wrapper throws a non-SSRF error', async () => {
			vi.mocked(safeOutboundFetch).mockRejectedValueOnce(new Error('network'));
			const p = makePayload('document.deleted');
			const b = JSON.stringify(p);
			const result = await deliverWebhook(
				'https://hooks.example.com/r',
				b,
				buildRequestHeaders('s', p, b),
				p.event
			);
			expect(result.success).toBe(false);
			expect(result.responseStatus).toBeNull();
			expect(result.responseBody).toBe('network');
		});
	});
});
