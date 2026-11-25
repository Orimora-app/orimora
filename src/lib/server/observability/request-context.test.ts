import { describe, it, expect, vi } from 'vitest';
import { runWithRequestContext, getCorrelationId } from './request-context';
// Importing the server logger wires the ambient correlation-id provider (E4.3).
import { logger } from '#lib/server/logger.ts';

describe('request context + correlation-id logging (E4.3)', () => {
	it('binds and reads the correlation id within the async scope', () => {
		expect(getCorrelationId()).toBeUndefined();
		const seen = runWithRequestContext({ correlationId: 'cid-1' }, () => getCorrelationId());
		expect(seen).toBe('cid-1');
		// Restored to empty once the scope exits.
		expect(getCorrelationId()).toBeUndefined();
	});

	it('survives across an await boundary', async () => {
		const seen = await runWithRequestContext({ correlationId: 'cid-async' }, async () => {
			await Promise.resolve();
			return getCorrelationId();
		});
		expect(seen).toBe('cid-async');
	});

	it('auto-attaches the correlation id to log lines within a request', () => {
		const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
		runWithRequestContext({ correlationId: 'cid-xyz' }, () => logger.info('inside'));
		expect(String(spy.mock.calls[0]?.[0])).toContain('cid-xyz');

		spy.mockClear();
		logger.info('outside');
		expect(String(spy.mock.calls[0]?.[0])).not.toContain('cid-xyz');
		spy.mockRestore();
	});
});
