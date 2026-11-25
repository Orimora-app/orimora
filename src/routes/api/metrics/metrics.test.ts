/**
 * TA-05: the Prometheus metrics endpoint is token-gated with a constant-time
 * bearer comparison. The reject paths (disabled, missing/wrong token) were
 * untested — only the outbound webhook signing had coverage. These tests pin the
 * gate: no token configured → 404, wrong/absent token → 401, correct token →
 * 200 with the metrics body and a no-store cache header.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
	renderMetrics: vi.fn(),
}));

vi.mock('#lib/server/observability/metrics.ts', () => ({ renderMetrics: m.renderMetrics }));
vi.mock('#lib/server/config.ts', () => ({ config: { metricsToken: 'secret-token' } }));

import { GET } from './+server';
import { config } from '#lib/server/config.ts';

// config is typed readonly; the test mock is a plain object, so cast to mutate it.
function setMetricsToken(value: string) {
	(config as { metricsToken: string }).metricsToken = value;
}

function metricsEvent(authorization?: string) {
	const headers: Record<string, string> = {};
	if (authorization !== undefined) headers.Authorization = authorization;
	const request = new Request('http://localhost/api/metrics', { method: 'GET', headers });
	return { request } as never;
}

describe('GET /api/metrics — token gate (TA-05)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setMetricsToken('secret-token');
		m.renderMetrics.mockResolvedValue({
			body: '# HELP orimora_up 1',
			contentType: 'text/plain; version=0.0.4',
		});
	});

	it('returns 404 when metrics are not enabled (no token configured)', async () => {
		setMetricsToken('');
		const res = await GET(metricsEvent('Bearer secret-token'));
		expect(res.status).toBe(404);
		expect(m.renderMetrics).not.toHaveBeenCalled();
	});

	it('returns 401 when the Authorization header is absent', async () => {
		const res = await GET(metricsEvent());
		expect(res.status).toBe(401);
		expect(m.renderMetrics).not.toHaveBeenCalled();
	});

	it('returns 401 for a wrong token of the same length (constant-time mismatch)', async () => {
		const res = await GET(metricsEvent('Bearer secret-tokeX'));
		expect(res.status).toBe(401);
		expect(m.renderMetrics).not.toHaveBeenCalled();
	});

	it('returns 401 for a wrong token of a different length', async () => {
		const res = await GET(metricsEvent('Bearer short'));
		expect(res.status).toBe(401);
		expect(m.renderMetrics).not.toHaveBeenCalled();
	});

	it('returns 200 with the metrics body and a no-store cache header for the correct token', async () => {
		const res = await GET(metricsEvent('Bearer secret-token'));
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toBe('text/plain; version=0.0.4');
		expect(res.headers.get('Cache-Control')).toBe('no-store');
		expect(await res.text()).toBe('# HELP orimora_up 1');
		expect(m.renderMetrics).toHaveBeenCalledTimes(1);
	});
});
