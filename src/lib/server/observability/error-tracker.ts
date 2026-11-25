import { randomUUID } from 'node:crypto';
import { logger } from '#lib/server/logger.ts';
import { config } from '#lib/server/config.ts';

/**
 * Error tracking (E4.4) — a tiny, dependency-free client that speaks the Sentry
 * "envelope" ingest protocol. Because that protocol is what self-hosted Sentry
 * and GlitchTip also accept, pointing `SENTRY_DSN` at any of them works with no
 * code change and no vendor lock-in. We deliberately do NOT pull in `@sentry/node`:
 * the surface we need (capture an exception/message, scrub PII, fire-and-forget)
 * is small, and owning the payload gives us full control over what leaves the box.
 *
 * Scope: only **5xx / unexpected** server errors (wired in `hooks.server.ts`
 * `handleError`, which never fires for expected `error(4xx)`) plus explicit
 * **auth-failure** signals (SSO callback failures). Routine 4xx is never reported.
 *
 * PII: we construct the event ourselves and never attach request bodies, headers,
 * cookies, user emails or IPs. Free-text fields (message, exception value, stack)
 * are additionally scrubbed for emails and token-shaped strings.
 */

export type ErrorLevel = 'fatal' | 'error' | 'warning';

export interface CaptureContext {
	level?: ErrorLevel;
	/** Indexed tags (kept short, non-PII): status, route, method, provider, … */
	tags?: Record<string, string | number | undefined>;
	/** Extra, non-indexed context. Scrubbed before sending. */
	extra?: Record<string, unknown>;
	/** Logical transaction name (e.g. the route id). */
	transaction?: string;
	/** Override Sentry's default grouping. */
	fingerprint?: string[];
}

export interface ErrorTracker {
	readonly enabled: boolean;
	captureException(error: unknown, ctx?: CaptureContext): void;
	captureMessage(message: string, ctx?: CaptureContext): void;
}

interface ParsedDsn {
	envelopeUrl: string;
	publicKey: string;
}

/**
 * Parse a Sentry/GlitchTip DSN into its ingest envelope URL + public key.
 * DSN shape: `https://<publicKey>@<host>[:port][/<path>]/<projectId>`.
 * Returns null for an empty or malformed DSN (→ tracker stays disabled).
 */
export function parseDsn(dsn: string): ParsedDsn | null {
	if (!dsn) return null;
	try {
		const url = new URL(dsn);
		const publicKey = url.username;
		if (!publicKey) return null;
		// The path is `[/optional/prefix]/<projectId>`; projectId is the last segment.
		const segments = url.pathname.split('/').filter(Boolean);
		const projectId = segments.pop();
		if (!projectId) return null;
		const prefix = segments.length ? `/${segments.join('/')}` : '';
		const envelopeUrl = `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`;
		return { envelopeUrl, publicKey };
	} catch {
		return null;
	}
}

// Credentials embedded in a connection string: scheme://user:pass@host → strip user:pass.
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]*):\/\/[^/\s:@]+:[^/\s@]+@/gi;
// `Authorization: Bearer <token>` — redact the whole token.
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
// JWT (three base64url segments).
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Prefixed API/SCIM keys and long hex/base64url secrets.
const TOKEN_RE = /\b(?:kb|mcp|sk|pk|scim)_[A-Za-z0-9_-]{8,}\b|\b[A-Fa-f0-9]{32,}\b/g;

/**
 * Redact PII / secrets from free text before it leaves the box (audit F5):
 * connection-string credentials, Bearer tokens, JWTs, emails, and prefixed/opaque
 * API & SCIM keys. Applied to messages, exception values, stacks, tags and extra.
 */
export function scrubString(value: string): string {
	return value
		.replace(URL_CRED_RE, (_m, scheme: string) => `${scheme}://[redacted]@`)
		.replace(BEARER_RE, 'Bearer [redacted]')
		.replace(JWT_RE, '[jwt]')
		.replace(EMAIL_RE, '[email]')
		.replace(TOKEN_RE, '[redacted]');
}

function scrubDeep(value: unknown): unknown {
	if (typeof value === 'string') return scrubString(value);
	if (Array.isArray(value)) return value.map(scrubDeep);
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			// Drop obviously-sensitive keys outright.
			if (/pass|secret|token|cookie|authorization|api[-_]?key/i.test(k)) {
				out[k] = '[redacted]';
			} else {
				out[k] = scrubDeep(v);
			}
		}
		return out;
	}
	return value;
}

function stringTags(tags?: CaptureContext['tags']): Record<string, string> {
	const out: Record<string, string> = {};
	if (!tags) return out;
	for (const [k, v] of Object.entries(tags)) {
		if (v !== undefined && v !== null) out[k] = scrubString(String(v));
	}
	return out;
}

function toException(error: unknown): { type: string; value: string; stack?: string } {
	if (error instanceof Error) {
		return {
			type: error.name || 'Error',
			value: scrubString(error.message || ''),
			stack: error.stack ? scrubString(error.stack) : undefined,
		};
	}
	return { type: 'Error', value: scrubString(String(error)) };
}

class SentryHttpTracker implements ErrorTracker {
	readonly enabled = true;
	constructor(
		private readonly dsn: ParsedDsn,
		private readonly environment: string,
		private readonly release: string,
		private readonly fetchImpl: typeof fetch
	) {}

	captureException(error: unknown, ctx: CaptureContext = {}): void {
		const ex = toException(error);
		this.send({
			level: ctx.level ?? 'error',
			exception: { values: [{ type: ex.type, value: ex.value }] },
			extra: { ...(ex.stack ? { stack: ex.stack } : {}), ...scrubExtra(ctx.extra) },
			ctx,
		});
	}

	captureMessage(message: string, ctx: CaptureContext = {}): void {
		this.send({
			level: ctx.level ?? 'warning',
			message: { formatted: scrubString(message) },
			extra: scrubExtra(ctx.extra),
			ctx,
		});
	}

	private send(parts: {
		level: ErrorLevel;
		exception?: unknown;
		message?: unknown;
		extra?: Record<string, unknown>;
		ctx: CaptureContext;
	}): void {
		try {
			const eventId = randomUUID().replace(/-/g, '');
			const event = {
				event_id: eventId,
				timestamp: Math.floor(Date.now() / 1000),
				platform: 'node',
				logger: 'orimora',
				level: parts.level,
				environment: this.environment,
				...(this.release ? { release: this.release } : {}),
				...(parts.ctx.transaction ? { transaction: parts.ctx.transaction } : {}),
				...(parts.exception ? { exception: parts.exception } : {}),
				...(parts.message ? { message: parts.message } : {}),
				tags: stringTags(parts.ctx.tags),
				...(parts.extra && Object.keys(parts.extra).length ? { extra: parts.extra } : {}),
				...(parts.ctx.fingerprint ? { fingerprint: parts.ctx.fingerprint } : {}),
			};
			const envelope =
				JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }) +
				'\n' +
				JSON.stringify({ type: 'event' }) +
				'\n' +
				JSON.stringify(event);

			const controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 5000);
			void this.fetchImpl(this.dsn.envelopeUrl, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-sentry-envelope',
					'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${this.dsn.publicKey}, sentry_client=orimora/1.0`,
				},
				body: envelope,
				signal: controller.signal,
			})
				.catch(() => {
					// Never let error reporting break a request; swallow transport failures.
				})
				.finally(() => clearTimeout(timeout));
		} catch (err) {
			// Defensive: a tracker must never throw into the caller.
			logger.warn('error-tracker: capture failed', {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
}

function scrubExtra(extra?: Record<string, unknown>): Record<string, unknown> {
	if (!extra) return {};
	return scrubDeep(extra) as Record<string, unknown>;
}

const NOOP: ErrorTracker = {
	enabled: false,
	captureException: () => {},
	captureMessage: () => {},
};

/**
 * Build a tracker from a DSN. Returns a no-op tracker when the DSN is empty or
 * malformed (logged once). `fetchImpl` is injectable for tests.
 */
export function createErrorTracker(
	opts: { dsn: string; environment: string; release: string },
	fetchImpl: typeof fetch = fetch
): ErrorTracker {
	const parsed = parseDsn(opts.dsn);
	if (!parsed) {
		if (opts.dsn) logger.warn('error-tracker: SENTRY_DSN set but unparseable — disabled');
		return NOOP;
	}
	logger.info('error-tracker: enabled', { environment: opts.environment });
	return new SentryHttpTracker(parsed, opts.environment, opts.release, fetchImpl);
}

// Cached on globalThis so Vite HMR doesn't re-create it (and re-log) every reload.
const KEY = Symbol.for('orimora.observability.errorTracker');
const g = globalThis as typeof globalThis & { [KEY]?: ErrorTracker };

/** The process-wide error tracker (no-op unless `SENTRY_DSN` is configured). */
export function getErrorTracker(): ErrorTracker {
	return (g[KEY] ??= createErrorTracker({
		dsn: config.sentry.dsn,
		environment: config.sentry.environment,
		release: config.sentry.release,
	}));
}
