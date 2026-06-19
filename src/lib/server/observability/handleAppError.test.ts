import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { handleAppError } from './handleAppError';
import { InfrastructureError, DomainError, AuthzError, ValidationError } from '../errors';

const TRACKER_KEY = Symbol.for('orimora.observability.errorTracker');

type HttpishError = { status: number; body: { message: string } };
type Capture = { error: unknown; ctx: Record<string, unknown> | undefined };

/** Runs `handleAppError` and returns the thrown value (it always throws). */
function caught(fn: () => never): unknown {
	try {
		fn();
	} catch (e) {
		return e;
	}
	throw new Error('expected handleAppError to throw');
}

describe('handleAppError boundary (M-2)', () => {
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

	it('maps InfrastructureError to 503 and escalates fatal to the tracker', () => {
		const e = caught(() =>
			handleAppError(new InfrastructureError('db'), { transaction: 'auth.magicLink' })
		) as HttpishError;

		expect(e.status).toBe(503);
		expect(captured).toHaveLength(1);
		const ctx = captured[0]!.ctx!;
		expect(ctx.level).toBe('fatal');
		expect((ctx.tags as Record<string, unknown>).subsystem).toBe('db');
		expect(ctx.transaction).toBe('auth.magicLink');
	});

	it('maps AuthzError to 403 without tracking', () => {
		const e = caught(() =>
			handleAppError(new AuthzError('nope'), { transaction: 't' })
		) as HttpishError;
		expect(e.status).toBe(403);
		expect(captured).toHaveLength(0);
	});

	it('maps ValidationError to 422 and surfaces its message', () => {
		const e = caught(() =>
			handleAppError(new ValidationError('bad input'), { transaction: 't' })
		) as HttpishError;
		expect(e.status).toBe(422);
		expect(e.body.message).toBe('bad input');
		expect(captured).toHaveLength(0);
	});

	it('maps DomainError to 400 and surfaces its message', () => {
		const e = caught(() =>
			handleAppError(new DomainError('over quota'), { transaction: 't' })
		) as HttpishError;
		expect(e.status).toBe(400);
		expect(e.body.message).toBe('over quota');
	});

	it('rethrows a non-AppError unchanged for SvelteKit handleError to scrub', () => {
		const original = new Error('boom');
		const thrown = caught(() => handleAppError(original, { transaction: 't' }));
		expect(thrown).toBe(original);
		expect(captured).toHaveLength(0);
	});
});
