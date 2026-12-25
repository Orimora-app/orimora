import { Registry, collectDefaultMetrics, Counter, Histogram } from 'prom-client';

/**
 * Prometheus metrics (E4.2).
 *
 * The registry + metric instruments are cached on `globalThis` so Vite HMR
 * re-evaluation (and repeated test imports) never re-register a metric name
 * (prom-client throws on duplicates). Labels are kept LOW-cardinality on
 * purpose — `route` is the SvelteKit route id (a bounded pattern, not the raw
 * path), never a userId or raw url.
 */
interface MetricsBundle {
	registry: Registry;
	httpRequestsTotal: Counter<'route' | 'method' | 'status'>;
	httpRequestDuration: Histogram<'route' | 'method'>;
	authAttemptsTotal: Counter<'method' | 'outcome'>;
	rateLimitBlocksTotal: Counter<'bucket'>;
	auditEventsTotal: Counter<'action' | 'outcome'>;
	auditWriteFailuresTotal: Counter<'action'>;
}

function build(): MetricsBundle {
	const registry = new Registry();
	collectDefaultMetrics({ register: registry });
	return {
		registry,
		httpRequestsTotal: new Counter({
			name: 'http_requests_total',
			help: 'Total HTTP requests by route, method and status.',
			labelNames: ['route', 'method', 'status'],
			registers: [registry],
		}),
		httpRequestDuration: new Histogram({
			name: 'http_request_duration_seconds',
			help: 'HTTP request duration in seconds by route and method.',
			labelNames: ['route', 'method'],
			buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2.5, 5, 10],
			registers: [registry],
		}),
		authAttemptsTotal: new Counter({
			name: 'auth_attempts_total',
			help: 'Authentication attempts by method and outcome.',
			labelNames: ['method', 'outcome'],
			registers: [registry],
		}),
		rateLimitBlocksTotal: new Counter({
			name: 'rate_limit_blocks_total',
			help: 'Requests blocked by a rate limiter, by bucket.',
			labelNames: ['bucket'],
			registers: [registry],
		}),
		auditEventsTotal: new Counter({
			name: 'audit_events_total',
			help: 'Audit events recorded, by action and outcome.',
			labelNames: ['action', 'outcome'],
			registers: [registry],
		}),
		auditWriteFailuresTotal: new Counter({
			name: 'audit_write_failures_total',
			help: 'Audit events that could not be written and are missing from the trail, by action.',
			labelNames: ['action'],
			registers: [registry],
		}),
	};
}

const KEY = Symbol.for('orimora.observability.metrics');
const g = globalThis as typeof globalThis & { [KEY]?: MetricsBundle };
const bundle: MetricsBundle = (g[KEY] ??= build());

export const metricsRegistry = bundle.registry;
export const httpRequestsTotal = bundle.httpRequestsTotal;
export const httpRequestDuration = bundle.httpRequestDuration;
export const authAttemptsTotal = bundle.authAttemptsTotal;
export const rateLimitBlocksTotal = bundle.rateLimitBlocksTotal;
export const auditEventsTotal = bundle.auditEventsTotal;

/** Records an audit-event metric (called by the audit service). */
export function recordAuditMetric(action: string, outcome: string): void {
	auditEventsTotal.inc({ action, outcome });
}

/** Records an audit event that was not written (called by `audit-write-failures.ts`). */
export function recordAuditWriteFailureMetric(action: string): void {
	bundle.auditWriteFailuresTotal.inc({ action });
}

/** Records a rate-limit block (called by the rate-limit hook). */
export function recordRateLimitBlock(bucket: string): void {
	rateLimitBlocksTotal.inc({ bucket });
}

/** Records an auth attempt outcome. */
export function recordAuthAttempt(method: string, outcome: 'success' | 'failure'): void {
	authAttemptsTotal.inc({ method, outcome });
}

/** Renders the Prometheus exposition text + its content type. */
export async function renderMetrics(): Promise<{ body: string; contentType: string }> {
	return {
		body: await metricsRegistry.metrics(),
		contentType: metricsRegistry.contentType,
	};
}
