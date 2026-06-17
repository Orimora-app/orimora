/**
 * Magic-bytes verification for uploaded images (F-03-004 + F-03-022).
 *
 * Pre-fix the upload routes (`attachments.upload`, `users.uploadAvatar`,
 * `teams.uploadLogo`) trusted the browser-supplied `file.type` header
 * and the file-name extension as authority. Both are 100 % client-controlled
 * — a malicious user can submit a `.jpg` filename + `image/jpeg` MIME
 * header on top of arbitrary bytes (PHP, JavaScript, HTML, exfil archives).
 * The server then writes the bytes to disk under a name + Content-Type
 * the browser will happily honour, opening:
 *   - misc-server-config XSS (nginx default + `.html`/`.svg` extension),
 *   - storage-pollution / DSGVO-grade compliance gaps,
 *   - downstream integration risks (image-processing libs that trip on
 *     non-image bytes can crash workers).
 *
 * `file-type` (https://github.com/sindresorhus/file-type) inspects the
 * actual leading bytes of the buffer (PNG/JPEG/GIF/WebP/AVIF all have
 * stable signatures) and returns the format it recognises. SVG is
 * intentionally NOT covered by `file-type` because it is text-based and
 * has no fixed magic-byte sequence — for SVG we fall back to a tiny
 * structural check (XML or `<svg` prelude) and rely on the existing
 * `sanitizeSvg` / DOMPurify pipeline for actual XSS-stripping. That two-
 * layer model keeps the upload routes' SVG support intact while still
 * rejecting "I claim svg+xml but the bytes are PHP source" payloads.
 *
 * Helper is kept side-effect-free (no disk IO, no logger imports) so
 * the upload routes can call it before they touch the filesystem and
 * vitest cases can drive it directly with synthetic buffers.
 */

import { fileTypeFromBuffer } from 'file-type';

export type MagicBytesResult =
	| { ok: true; mime: string }
	| { ok: false; reason: 'mismatch' | 'unrecognized' | 'svg-not-xml'; detectedMime?: string };

/**
 * SVG sanity-check — `file-type` returns `undefined` for SVG because XML
 * has no fixed magic-byte signature. We accept anything whose first
 * non-whitespace token is either an XML declaration or an `<svg` tag.
 * Caller must still run the bytes through DOMPurify before persisting
 * — this is a sanity gate, not an XSS scrubber.
 */
function looksLikeSvg(buffer: Uint8Array | Buffer): boolean {
	const text = Buffer.isBuffer(buffer)
		? buffer.toString('utf-8', 0, Math.min(512, buffer.byteLength))
		: Buffer.from(buffer.subarray(0, Math.min(512, buffer.byteLength))).toString('utf-8');
	const stripped = text.replace(/^[\s\uFEFF]+/, '');
	if (stripped.startsWith('<?xml')) {
		return /<svg[\s>]/i.test(stripped);
	}
	return /^<svg[\s>]/i.test(stripped);
}

/**
 * Verifies the buffer's leading bytes match `claimedMime`. SVG is handled
 * via a structural XML/`<svg>` check (see module note); every other
 * supported image type is checked via `file-type`'s magic-byte detector.
 *
 * Returns a discriminated result rather than throwing — upload routes
 * already have well-formed `fail(..., 415)` paths and benefit from
 * having the detected MIME in the error log when the mismatch is
 * harmless (e.g. a user renamed `.png` to `.jpg`).
 */
export async function verifyImageMagicBytes(
	buffer: Uint8Array | Buffer,
	claimedMime: string
): Promise<MagicBytesResult> {
	if (claimedMime === 'image/svg+xml') {
		if (looksLikeSvg(buffer)) {
			return { ok: true, mime: 'image/svg+xml' };
		}
		return { ok: false, reason: 'svg-not-xml' };
	}

	const detected = await fileTypeFromBuffer(buffer);
	if (!detected) {
		return { ok: false, reason: 'unrecognized' };
	}
	if (detected.mime !== claimedMime) {
		return { ok: false, reason: 'mismatch', detectedMime: detected.mime };
	}
	return { ok: true, mime: detected.mime };
}
