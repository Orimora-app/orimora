/**
 * Shared SVG sanitiser for every upload path that accepts `image/svg+xml`
 * (team logos, image attachments). This is the authoritative XSS filter for
 * uploaded SVGs (F-03-010): scripts, event handlers, and the
 * `href`/`xlink:href`/`formaction` external-resource loopholes are all
 * removed BEFORE the bytes are persisted. Serving-side headers are defense
 * in depth on top of this, never a replacement.
 */

import DOMPurify from 'isomorphic-dompurify';

export function sanitizeSvg(raw: Buffer): Buffer {
	const clean = DOMPurify.sanitize(raw.toString('utf-8'), {
		USE_PROFILES: { svg: true, svgFilters: true },
		ADD_TAGS: [
			'svg',
			'use',
			'defs',
			'clipPath',
			'mask',
			'pattern',
			'linearGradient',
			'radialGradient',
			'stop',
		],
		FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
		FORBID_ATTR: [
			'onload',
			'onerror',
			'onclick',
			'onmouseover',
			'onfocus',
			'onblur',
			// External-resource loophole on `<use>` and `<image>`. Block BOTH
			// spellings: SVG 1.1 uses `xlink:href`, SVG 2 dropped the xlink
			// namespace and uses bare `href`. DOMPurify's default SVG profile
			// only catches the legacy spelling — F-03-010.
			//
			// Trade-off: this also blocks legitimate intra-document
			// `<use href="#id">` fragments. Acceptable because (a) blocking is
			// irreversible at this layer without a fragment-only allow-pass,
			// (b) corp-logo SVGs are a tiny minority and authors can pre-flatten,
			// (c) a logo that fetches `https://evil/logo.svg` at render time is an
			// active CSRF/phishing/data-exfil vector.
			'href',
			'xlink:href',
			// `formaction` on form children would override the form action at
			// submit time — same external-action class as `<use href>`.
			'formaction',
		],
		ALLOW_DATA_ATTR: false,
	});
	return Buffer.from(clean, 'utf-8');
}
