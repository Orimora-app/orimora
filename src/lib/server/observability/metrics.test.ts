import { describe, it, expect } from 'vitest';
import {
	httpRequestsTotal,
	recordAuditMetric,
	recordRateLimitBlock,
	recordAuthAttempt,
	renderMetrics,
} from './metrics';

describe('Prometheus metrics (E4.2)', () => {
	it('renders custom + default metrics in the Prometheus exposition format', async () => {
		httpRequestsTotal.inc({ route: '/api/documents.create', method: 'POST', status: '201' });
		recordAuditMetric('document.delete', 'success');
		recordRateLimitBlock('api');
		recordAuthAttempt('oidc', 'failure');

		const { body, contentType } = await renderMetrics();
		expect(contentType).toContain('text/plain');

		// Custom instruments are present and carry their labels.
		expect(body).toContain('http_requests_total');
		expect(body).toContain('http_request_duration_seconds');
		expect(body).toContain('audit_events_total');
		expect(body).toContain('action="document.delete"');
		expect(body).toContain('rate_limit_blocks_total');
		expect(body).toContain('auth_attempts_total');
		expect(body).toContain('method="oidc"');

		// Default Node process metrics are collected too.
		expect(body).toContain('process_cpu_user_seconds_total');
	});

	it('keeps a single registry across imports (no duplicate-registration throw)', async () => {
		// A second import must reuse the globalThis-cached registry.
		const again = await import('./metrics');
		expect(again.metricsRegistry).toBeDefined();
		await expect(again.renderMetrics()).resolves.toHaveProperty('body');
	});
});
