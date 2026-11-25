/**
 * Login magicLink action — H-1 boundary (audit 2026-06-18).
 *
 * The action must NOT swallow an infrastructure failure during the magic-link
 * send: it escalates to the error tracker at `fatal` and answers with a neutral
 * 503 (which still leaks nothing about account existence), instead of faking
 * `success: true`. The send orchestration itself lives in (and is tested via)
 * the sendMagicLink use-case; here we assert the route-level decision.
 *
 * Requires Redis (the action rate-limits before sending) — provided by the CI
 * `redis` service and the local dev stack, like the Postgres-backed tests.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Rate limiting is a Redis-backed collaborator checked BEFORE the send; it is
// not usable in the vitest process (the ioredis client is not connected, so it
// fail-closes to 429). Stub the seam so this test exercises the action's H-1
// decision, not the rate limiter (which has its own tests).
vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));

import { actions } from './+page.server';
import { checkRateLimit } from '#lib/server/rate-limit.ts';

const TRACKER_KEY = Symbol.for('orimora.observability.errorTracker');

type Capture = { error: unknown; ctx: Record<string, unknown> | undefined };

/** A unique-ish client IP keeps the per-IP rate-limit bucket from bleeding across runs. */
function uniqueIp(): string {
	const n = Date.now();
	return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
}

function magicLinkEvent(opts: { db: unknown; email: string; ip: string }) {
	const form = new FormData();
	form.set('email', opts.email);
	const request = new Request('http://localhost/login?/magicLink', {
		method: 'POST',
		body: form,
	});
	return {
		request,
		locals: { db: opts.db },
		cookies: { get: () => undefined },
		getClientAddress: () => opts.ip,
	} as unknown as Parameters<NonNullable<typeof actions.magicLink>>[0];
}

describe('login magicLink action — H-1 infrastructure escalation', () => {
	let captured: Capture[];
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

	it('returns 503 and escalates fatal when the send hits an infrastructure failure', async () => {
		// Token creation fails at the DB → sendMagicLink throws InfrastructureError(db).
		const throwingDb = {
			insert: () => ({ values: () => Promise.reject(new Error('db down')) }),
		};
		const email = `h1-${Date.now()}@example.com`;

		const res = (await actions.magicLink!(
			magicLinkEvent({ db: throwingDb, email, ip: uniqueIp() })
		)) as { status: number; data: { error: string; email: string } };

		expect(res.status).toBe(503);
		// Enumeration-safe: a neutral message + the echoed email, no account hint.
		expect(res.data.email).toBe(email);
		expect(res.data.error).not.toMatch(/exist|found|registered/i);

		const fatal = captured.find((c) => c.ctx?.level === 'fatal');
		expect(fatal).toBeDefined();
		expect(fatal!.ctx!.transaction).toBe('auth.magicLink');
		expect((fatal!.ctx!.tags as Record<string, unknown>).subsystem).toBe('db');
	});

	it('rejects an invalid email with 400 before any send', async () => {
		const res = (await actions.magicLink!(
			magicLinkEvent({ db: {}, email: 'not-an-email', ip: uniqueIp() })
		)) as { status: number; data: { error: string } };

		expect(res.status).toBe(400);
		expect(captured).toHaveLength(0);
	});
});

describe('login checkSso action — M-5 account-primary rate limit', () => {
	function ssoEvent(opts: { email: string; ip: string }) {
		const form = new FormData();
		form.set('email', opts.email);
		const request = new Request('http://localhost/login?/checkSso', {
			method: 'POST',
			body: form,
		});
		return {
			request,
			locals: { db: {} },
			url: new URL('http://localhost/login'),
			getClientAddress: () => opts.ip,
		} as unknown as Parameters<NonNullable<typeof actions.checkSso>>[0];
	}

	it('rejects with 429 when the per-email bucket is exhausted, before any IP/DB work', async () => {
		// The first checkRateLimit call is the sso-discover:email bucket — block it.
		vi.mocked(checkRateLimit).mockImplementationOnce(async () => ({
			allowed: false,
			remaining: 0,
		}));

		const res = (await actions.checkSso!(ssoEvent({ email: 'a@b.co', ip: '10.0.0.1' }))) as {
			status: number;
			data: { ssoError: string };
		};

		// 429 proves it returned at the email bucket (locals.db is {} — a DB touch would throw).
		expect(res.status).toBe(429);
		expect(res.data.ssoError).toMatch(/too many/i);
	});
});
