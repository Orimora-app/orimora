/**
 * F-08-003: Gemini API key MUST go in `x-goog-api-key` header, NOT in the
 * `?key=` URL query parameter (which leaks into reverse-proxy access logs,
 * APM traces, and any downstream logging surface).
 *
 * M-3: provider requests now go through `aiProviderFetch` (SSRF-safe outbound)
 * rather than the global `fetch`, so the test mocks that helper.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { GoogleProvider, testGoogleConnection } from './google';
import { aiProviderFetch } from './outbound';

vi.mock('./outbound', () => ({
	aiProviderFetch: vi.fn(),
	AI_STREAM_TIMEOUT_MS: 600_000,
	AI_REQUEST_TIMEOUT_MS: 120_000,
}));

const mockFetch = vi.mocked(aiProviderFetch);

afterEach(() => {
	vi.clearAllMocks();
});

describe('GoogleProvider — API key transport (F-08-003)', () => {
	function captureFetch(response: Response): {
		calls: Array<{ url: string; init: RequestInit }>;
	} {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		mockFetch.mockImplementation(async (url, init) => {
			calls.push({ url, init: init as RequestInit });
			return response;
		});
		return { calls };
	}

	it('streamGenerateContent: sends key in x-goog-api-key header, NOT in URL query', async () => {
		const { calls } = captureFetch(
			new Response(
				new ReadableStream({
					start(controller) {
						controller.close();
					},
				}),
				{ status: 200, headers: { 'content-type': 'text/event-stream' } }
			)
		);
		const provider = new GoogleProvider({ model: 'gemini-pro', apiKey: 'AIza-secret-1234' });

		const iter = provider.stream([{ role: 'user', content: 'hi' }]);
		// eslint-disable-next-line no-empty
		for await (const _ of iter) {
		}

		expect(calls).toHaveLength(1);
		const { url, init } = calls[0]!;
		expect(url).not.toContain('key=AIza');
		expect(url).not.toContain('AIza');
		expect(url).toContain('alt=sse');
		const headers = init.headers as Record<string, string>;
		expect(headers['x-goog-api-key']).toBe('AIza-secret-1234');
	});

	it('testGoogleConnection: same — key in header, not URL', async () => {
		const { calls } = captureFetch(
			new Response(JSON.stringify({ candidates: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			})
		);

		const result = await testGoogleConnection({
			model: 'gemini-pro',
			apiKey: 'AIza-test-key',
		});
		expect(result.ok).toBe(true);
		expect(calls).toHaveLength(1);
		const { url, init } = calls[0]!;
		expect(url).not.toContain('key=');
		expect(url).not.toContain('AIza');
		const headers = init.headers as Record<string, string>;
		expect(headers['x-goog-api-key']).toBe('AIza-test-key');
	});
});
