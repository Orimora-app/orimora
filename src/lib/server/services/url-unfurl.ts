/**
 * Server-side link preview (Open Graph / basic meta) with SSRF protections.
 *
 * URL validation is delegated to the central `assertSafeOutboundUrl` /
 * `validateUnfurlUrl` in `#lib/server/utils/ssrf.ts`. Outbound fetches go through
 * `safeOutboundFetch` which adds DNS-rebinding protection by pinning the TCP
 * connection to a pre-validated IP set (Strang 2 Phase 2 / F-03-005).
 *
 * Multi-hop redirect handling: each redirect target is independently
 * re-validated and re-fetched via `safeOutboundFetch`. We use `redirect:
 * 'manual'` so each hop creates a fresh pinned Agent against its own
 * resolved IPs — without that, a public redirector could route to a
 * private intranet on the second hop after passing the first allow-check.
 */

import { validateUnfurlUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';

const MAX_RESPONSE_BYTES = 900_000;
const MAX_REDIRECTS = 4;
const FETCH_TIMEOUT_MS = 8_000;
const UNFURL_BLOCKED_HOSTS = ['localhost', '.localhost', '.internal'] as const;

export class UnfurlError extends Error {
	readonly code: string;

	constructor(code: string, message?: string) {
		super(message ?? code);
		this.name = 'UnfurlError';
		this.code = code;
	}
}

export interface UnfurlResult {
	url: string;
	title: string | null;
	description: string | null;
	image: string | null;
	siteName: string | null;
}

/**
 * Translates the central `SsrfError` codes into the more specific
 * `UnfurlError` codes that the unfurl API surface has historically returned.
 * Keeps the existing client-side error vocabulary stable while delegating
 * the actual SSRF policy to `validateUnfurlUrl`.
 */
function mapSsrfToUnfurl(err: SsrfError): UnfurlError {
	switch (err.code) {
		case 'DISALLOWED_SCHEME':
			return new UnfurlError('HTTPS_ONLY');
		case 'CREDENTIALS_NOT_ALLOWED':
			return new UnfurlError('CREDENTIALS_NOT_ALLOWED');
		case 'INVALID_URL':
			return new UnfurlError('INVALID_URL');
		case 'PRIVATE_IP':
		case 'DISALLOWED_HOST':
		case 'DNS_FAILED':
			return new UnfurlError('HOST_NOT_ALLOWED');
	}
}

/**
 * Validates a URL for outbound unfurl fetch. Async because the underlying
 * SSRF validator performs DNS resolution to mitigate rebinding attacks.
 *
 * Throws `UnfurlError` with the legacy code vocabulary on any violation.
 */
export async function assertSafeUnfurlUrl(href: string): Promise<URL> {
	try {
		return await validateUnfurlUrl(href.trim());
	} catch (err) {
		if (err instanceof SsrfError) throw mapSsrfToUnfurl(err);
		throw err;
	}
}

function resolveUrlMaybeRelative(base: string, candidate: string | null): string | null {
	if (!candidate?.trim()) return null;
	try {
		return new URL(candidate.trim(), base).href;
	} catch {
		return null;
	}
}

function metaContent(html: string, pattern: RegExp): string | null {
	const m = html.match(pattern);
	return m?.[1]?.trim() ? decodeBasicEntities(m[1].trim()) : null;
}

function decodeBasicEntities(s: string): string {
	return s
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>');
}

async function fetchUnfurlResponse(startUrl: URL): Promise<{ finalUrl: string; html: string }> {
	let current = startUrl.href;
	for (let i = 0; i <= MAX_REDIRECTS; i++) {
		let res: Response;
		let finalHref: string;
		try {
			const result = await safeOutboundFetch(current, {
				timeoutMs: FETCH_TIMEOUT_MS,
				redirect: 'manual',
				extraBlockedHosts: UNFURL_BLOCKED_HOSTS,
				init: {
					method: 'GET',
					headers: {
						'User-Agent': 'OrimoraLinkPreview/1.0',
						Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
					},
				},
			});
			res = result.response;
			finalHref = result.validatedUrl.href;
		} catch (err) {
			if (err instanceof SsrfError) throw mapSsrfToUnfurl(err);
			throw err;
		}

		if (res.status >= 300 && res.status < 400) {
			const loc = res.headers.get('location');
			if (!loc) throw new UnfurlError('REDIRECT_NO_LOCATION');
			current = new URL(loc, finalHref).href;
			continue;
		}

		if (!res.ok) {
			throw new UnfurlError('HTTP_ERROR', `HTTP ${res.status}`);
		}

		const ct = res.headers.get('content-type') ?? '';
		if (!ct.includes('text/html') && !ct.includes('application/xhtml')) {
			throw new UnfurlError('NOT_HTML');
		}

		const buf = await res.arrayBuffer();
		if (buf.byteLength > MAX_RESPONSE_BYTES) {
			throw new UnfurlError('RESPONSE_TOO_LARGE');
		}
		const html = new TextDecoder('utf-8', { fatal: false }).decode(buf);
		return { finalUrl: finalHref, html };
	}
	throw new UnfurlError('TOO_MANY_REDIRECTS');
}

/**
 * Fetches a public HTTPS page and extracts Open Graph / title / description / image.
 */
export async function unfurlUrl(href: string): Promise<UnfurlResult> {
	const first = await assertSafeUnfurlUrl(href);
	const { finalUrl, html } = await fetchUnfurlResponse(first);

	const title =
		metaContent(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i) ??
		metaContent(html, /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:title["']/i) ??
		metaContent(html, /<title[^>]*>([^<]{1,500})<\/title>/i);

	const description =
		metaContent(
			html,
			/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i
		) ??
		metaContent(
			html,
			/<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:description["']/i
		) ??
		metaContent(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i);

	const imageRaw =
		metaContent(html, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i) ??
		metaContent(html, /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:image["']/i);

	const siteName =
		metaContent(
			html,
			/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']*)["']/i
		) ??
		metaContent(html, /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:site_name["']/i);

	const image = resolveUrlMaybeRelative(finalUrl, imageRaw);

	return {
		url: finalUrl,
		title: title ?? null,
		description: description ?? null,
		image,
		siteName: siteName ?? null,
	};
}
