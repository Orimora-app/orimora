import { describe, expect, it } from 'vitest';
import { verifyImageMagicBytes } from './image-magic-bytes';

/**
 * Synthetic magic-byte fixtures.
 *
 * Each is the minimum prefix needed for `file-type` to recognise the
 * format unambiguously. Padding bytes after the signature are arbitrary
 * — `file-type` only inspects the leading bytes. Using fixtures (rather
 * than reading real files from disk) keeps the suite self-contained and
 * lets us reason about exactly which bytes are being tested.
 */
// `file-type` v22 detects PNG by reading the 8-byte signature *plus* the
// following IHDR chunk; the bare 8-byte preamble is not enough. We build
// a minimal valid PNG (1×1 RGBA) for that reason. Other formats are
// happy with shorter prefixes.
const PNG_SIG = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.from([0x00, 0x00, 0x00, 0x0d]),
	Buffer.from('IHDR'),
	Buffer.from([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00]),
	Buffer.from([0x1f, 0x15, 0xc4, 0x89]),
]);
const JPEG_SIG = Buffer.from([
	0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const GIF89A_SIG = Buffer.from('GIF89a', 'utf-8');
// WEBP needs a RIFF header with "WEBP" at offset 8 plus a chunk header for
// `file-type` to identify it as image/webp.
const WEBP_SIG = Buffer.concat([
	Buffer.from('RIFF', 'utf-8'),
	Buffer.from([0x24, 0x00, 0x00, 0x00]),
	Buffer.from('WEBP', 'utf-8'),
	Buffer.from('VP8 ', 'utf-8'),
	Buffer.from([0x18, 0x00, 0x00, 0x00]),
]);

describe('verifyImageMagicBytes', () => {
	it('accepts PNG bytes claimed as image/png', async () => {
		const result = await verifyImageMagicBytes(PNG_SIG, 'image/png');
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.mime).toBe('image/png');
	});

	it('accepts JPEG bytes claimed as image/jpeg', async () => {
		const result = await verifyImageMagicBytes(JPEG_SIG, 'image/jpeg');
		expect(result.ok).toBe(true);
	});

	it('accepts GIF89a bytes claimed as image/gif', async () => {
		const result = await verifyImageMagicBytes(GIF89A_SIG, 'image/gif');
		expect(result.ok).toBe(true);
	});

	it('accepts WEBP bytes claimed as image/webp', async () => {
		const result = await verifyImageMagicBytes(WEBP_SIG, 'image/webp');
		expect(result.ok).toBe(true);
	});

	it('rejects PNG bytes claimed as image/jpeg (mismatch)', async () => {
		const result = await verifyImageMagicBytes(PNG_SIG, 'image/jpeg');
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.reason).toBe('mismatch');
			expect(result.detectedMime).toBe('image/png');
		}
	});

	it('rejects unrecognized bytes (e.g. PHP source) claimed as image/png', async () => {
		const phpSource = Buffer.from('<?php echo "owned"; ?>', 'utf-8');
		const result = await verifyImageMagicBytes(phpSource, 'image/png');
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe('unrecognized');
	});

	it('rejects HTML-with-script-tag claimed as image/jpeg', async () => {
		const html = Buffer.from('<html><script>alert(1)</script></html>', 'utf-8');
		const result = await verifyImageMagicBytes(html, 'image/jpeg');
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe('unrecognized');
	});

	it('accepts SVG XML prelude claimed as image/svg+xml', async () => {
		const svg = Buffer.from(
			'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
			'utf-8'
		);
		const result = await verifyImageMagicBytes(svg, 'image/svg+xml');
		expect(result.ok).toBe(true);
	});

	it('accepts bare <svg root claimed as image/svg+xml', async () => {
		const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf-8');
		const result = await verifyImageMagicBytes(svg, 'image/svg+xml');
		expect(result.ok).toBe(true);
	});

	it('accepts SVG with leading BOM and whitespace', async () => {
		const svg = Buffer.from('\uFEFF   \n<svg></svg>', 'utf-8');
		const result = await verifyImageMagicBytes(svg, 'image/svg+xml');
		expect(result.ok).toBe(true);
	});

	it('rejects PHP-disguised-as-SVG claimed as image/svg+xml', async () => {
		const fake = Buffer.from('<?php phpinfo(); ?>', 'utf-8');
		const result = await verifyImageMagicBytes(fake, 'image/svg+xml');
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe('svg-not-xml');
	});

	it('rejects HTML-with-img-tag claimed as image/svg+xml', async () => {
		const html = Buffer.from('<html><body>not svg</body></html>', 'utf-8');
		const result = await verifyImageMagicBytes(html, 'image/svg+xml');
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe('svg-not-xml');
	});

	it('rejects XML-without-svg-root claimed as image/svg+xml', async () => {
		const xml = Buffer.from('<?xml version="1.0"?><rss></rss>', 'utf-8');
		const result = await verifyImageMagicBytes(xml, 'image/svg+xml');
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe('svg-not-xml');
	});

	it('handles Uint8Array input (not just Buffer) for SVG path', async () => {
		const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf-8');
		const u8 = new Uint8Array(svg);
		const result = await verifyImageMagicBytes(u8, 'image/svg+xml');
		expect(result.ok).toBe(true);
	});
});
