import { describe, expect, it, vi } from 'vitest';
import { parseDsn, scrubString, createErrorTracker } from './error-tracker';

describe('parseDsn', () => {
	it('parses a sentry.io DSN', () => {
		const r = parseDsn('https://abc123@o42.ingest.sentry.io/456');
		expect(r).toEqual({
			envelopeUrl: 'https://o42.ingest.sentry.io/api/456/envelope/',
			publicKey: 'abc123',
		});
	});

	it('parses a self-hosted / GlitchTip DSN with a path prefix', () => {
		const r = parseDsn('https://key@glitchtip.example.com/sub/path/7');
		expect(r).toEqual({
			envelopeUrl: 'https://glitchtip.example.com/sub/path/api/7/envelope/',
			publicKey: 'key',
		});
	});

	it('returns null for empty / malformed DSNs', () => {
		expect(parseDsn('')).toBeNull();
		expect(parseDsn('not a url')).toBeNull();
		expect(parseDsn('https://nokey.example.com/1')).toBeNull(); // no public key
		expect(parseDsn('https://key@host.example.com')).toBeNull(); // no project id
	});
});

describe('scrubString', () => {
	it('redacts email addresses', () => {
		expect(scrubString('failed for alice@example.com today')).toBe('failed for [email] today');
	});

	it('redacts token-shaped strings (api keys, long hex)', () => {
		expect(scrubString('key kb_abcdef123456 leaked')).toBe('key [redacted] leaked');
		expect(scrubString('digest a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6')).toBe('digest [redacted]');
	});

	it('redacts connection-string credentials (audit F5)', () => {
		expect(scrubString('connect to postgres://kb:s3cret@db.example.com:5432/app failed')).toBe(
			'connect to postgres://[redacted]@db.example.com:5432/app failed'
		);
		expect(scrubString('redis://user:pw@cache:6379')).toBe('redis://[redacted]@cache:6379');
	});

	it('redacts Bearer tokens, JWTs and scim_ tokens (audit F5)', () => {
		expect(scrubString('Authorization: Bearer abc.def-123_xyz')).toBe(
			'Authorization: Bearer [redacted]'
		);
		expect(scrubString('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-part here')).toBe(
			'token [jwt] here'
		);
		expect(scrubString('scim token scim_abcdef123456 leaked')).toBe(
			'scim token [redacted] leaked'
		);
	});

	it('leaves clean text untouched', () => {
		expect(scrubString('database connection refused')).toBe('database connection refused');
	});
});

describe('createErrorTracker', () => {
	const opts = {
		dsn: 'https://pub@sentry.example.com/9',
		environment: 'test',
		release: 'v1.2.3',
	};

	function mockFetch() {
		return vi.fn(() =>
			Promise.resolve(new Response(null, { status: 200 }))
		) as unknown as typeof fetch;
	}

	/** Pull the event JSON out of the 3-line Sentry envelope body. */
	function eventFrom(fetchMock: ReturnType<typeof vi.fn>) {
		const [, init] = fetchMock.mock.calls[0]!;
		const lines = (init.body as string).split('\n');
		return {
			header: JSON.parse(lines[0]!),
			itemHeader: JSON.parse(lines[1]!),
			event: JSON.parse(lines[2]!),
		};
	}

	it('is a no-op (disabled) when DSN is empty', () => {
		const f = mockFetch();
		const t = createErrorTracker({ ...opts, dsn: '' }, f);
		expect(t.enabled).toBe(false);
		t.captureException(new Error('boom'));
		expect(f).not.toHaveBeenCalled();
	});

	it('POSTs a scrubbed envelope to the ingest URL with the auth header', () => {
		const f = mockFetch() as unknown as ReturnType<typeof vi.fn>;
		const t = createErrorTracker(opts, f as unknown as typeof fetch);
		t.captureException(new Error('login failed for bob@corp.com'), {
			transaction: '/auth/x',
			tags: { status: 500, method: 'POST' },
			extra: { errorId: 'cid-1' },
		});

		expect(f).toHaveBeenCalledTimes(1);
		const [url, init] = f.mock.calls[0]!;
		expect(url).toBe('https://sentry.example.com/api/9/envelope/');
		expect(init.method).toBe('POST');
		expect((init.headers as Record<string, string>)['X-Sentry-Auth']).toContain(
			'sentry_key=pub'
		);

		const { itemHeader, event } = eventFrom(f);
		expect(itemHeader).toEqual({ type: 'event' });
		expect(event.level).toBe('error');
		expect(event.environment).toBe('test');
		expect(event.release).toBe('v1.2.3');
		expect(event.transaction).toBe('/auth/x');
		expect(event.tags).toEqual({ status: '500', method: 'POST' });
		// PII scrubbed in the exception value.
		expect(event.exception.values[0].value).toBe('login failed for [email]');
		expect(event.exception.values[0].type).toBe('Error');
	});

	it('captureMessage sends a warning-level message event', () => {
		const f = mockFetch() as unknown as ReturnType<typeof vi.fn>;
		const t = createErrorTracker(opts, f as unknown as typeof fetch);
		t.captureMessage('SAML assertion validation failed', {
			tags: { provider: 'saml' },
		});
		const { event } = eventFrom(f);
		expect(event.level).toBe('warning');
		expect(event.message.formatted).toBe('SAML assertion validation failed');
		expect(event.tags).toEqual({ provider: 'saml' });
	});

	it('never throws even if the transport rejects', () => {
		const f = vi.fn(() => Promise.reject(new Error('network'))) as unknown as typeof fetch;
		const t = createErrorTracker(opts, f);
		expect(() => t.captureException(new Error('x'))).not.toThrow();
	});
});
