/**
 * Unit tests for the attachment-export helpers shared by all three export
 * pathways (single doc, collection, team). Pure logic — no DB, no app
 * lifecycle. Runs fast and proves the bits the integration test in
 * `collection-zip.nested-and-images.test.ts` relies on are sound on their
 * own.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import JSZip from 'jszip';
import { mkdir, writeFile, rm } from 'fs/promises';
import { join } from 'path';
import {
	ATTACHMENT_PREFIX,
	UPLOADS_DIR,
	collectLocalImageSrcs,
	packImagesIntoZip,
	relativeImagePath,
} from './attachment-export';

const PNG_BYTES = Buffer.from(
	'89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6300010000000500015e2f1f200000000049454e44ae426082',
	'hex'
);

describe('collectLocalImageSrcs', () => {
	it('returns [] for null / non-object / shape-mismatched input', () => {
		expect(collectLocalImageSrcs(null)).toEqual([]);
		expect(collectLocalImageSrcs(undefined)).toEqual([]);
		expect(collectLocalImageSrcs('not an object')).toEqual([]);
		expect(collectLocalImageSrcs(42)).toEqual([]);
	});

	it('walks nested TipTap content and dedupes identical srcs', () => {
		const src = `${ATTACHMENT_PREFIX}team-a/pic.png`;
		const doc = {
			type: 'doc',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] },
				{ type: 'image', attrs: { src } },
				{
					type: 'blockquote',
					content: [{ type: 'image', attrs: { src } }],
				},
				{
					type: 'image',
					attrs: { src: `${ATTACHMENT_PREFIX}team-a/other.jpg` },
				},
			],
		};

		const result = collectLocalImageSrcs(doc);

		expect(result).toHaveLength(2);
		expect(result).toContain(src);
		expect(result).toContain(`${ATTACHMENT_PREFIX}team-a/other.jpg`);
	});

	it('skips external image URLs (only bundles local uploads)', () => {
		const doc = {
			type: 'doc',
			content: [
				{ type: 'image', attrs: { src: 'https://example.com/external.png' } },
				{ type: 'image', attrs: { src: 'data:image/png;base64,abc' } },
				{ type: 'image', attrs: { src: `${ATTACHMENT_PREFIX}team/local.png` } },
			],
		};

		expect(collectLocalImageSrcs(doc)).toEqual([`${ATTACHMENT_PREFIX}team/local.png`]);
	});
});

describe('relativeImagePath', () => {
	it('returns the image path verbatim for top-level .md files', () => {
		expect(relativeImagePath('doc.md', 'images/foo.png')).toBe('images/foo.png');
	});

	it('walks up one folder per nesting level', () => {
		expect(relativeImagePath('Parent/Parent.md', 'images/foo.png')).toBe('../images/foo.png');
		expect(relativeImagePath('Parent/Child/Child.md', 'images/foo.png')).toBe(
			'../../images/foo.png'
		);
		expect(relativeImagePath('A/B/C/D.md', 'images/foo.png')).toBe('../../../images/foo.png');
	});

	it('handles backslash-emitting platforms by normalising to forward slashes', () => {
		// path.relative on Windows would emit `..\images\foo.png` — we must
		// always produce POSIX-style separators so the exported markdown is
		// portable when the zip is unpacked elsewhere.
		expect(relativeImagePath('Parent/Parent.md', 'images/foo.png')).not.toContain('\\');
	});
});

describe('packImagesIntoZip', () => {
	const fixtureTeamDir = join(UPLOADS_DIR, '__test_attachment_export__');

	beforeAll(async () => {
		await mkdir(fixtureTeamDir, { recursive: true });
		await writeFile(join(fixtureTeamDir, 'first.png'), PNG_BYTES);
		await writeFile(join(fixtureTeamDir, 'second.png'), PNG_BYTES);
	});

	afterAll(async () => {
		await rm(fixtureTeamDir, { recursive: true, force: true }).catch(() => {});
	});

	it('bundles each referenced file under the given prefix and returns the src → path map', async () => {
		const zip = new JSZip();
		const a = `${ATTACHMENT_PREFIX}__test_attachment_export__/first.png`;
		const b = `${ATTACHMENT_PREFIX}__test_attachment_export__/second.png`;

		const map = await packImagesIntoZip(zip, [a, b], 'images/');

		expect(map.get(a)).toBe('images/first.png');
		expect(map.get(b)).toBe('images/second.png');
		expect(zip.file('images/first.png')).toBeTruthy();
		expect(zip.file('images/second.png')).toBeTruthy();
	});

	it('skips files that are missing on disk without aborting the export', async () => {
		const zip = new JSZip();
		const missing = `${ATTACHMENT_PREFIX}__test_attachment_export__/does-not-exist.png`;
		const present = `${ATTACHMENT_PREFIX}__test_attachment_export__/first.png`;

		const map = await packImagesIntoZip(zip, [missing, present], 'images/');

		expect(map.has(missing)).toBe(false);
		expect(map.get(present)).toBe('images/first.png');
	});

	it('rejects srcs that try to escape the uploads directory (path-traversal guard)', async () => {
		const zip = new JSZip();
		const escape = `${ATTACHMENT_PREFIX}../../etc/passwd`;
		const present = `${ATTACHMENT_PREFIX}__test_attachment_export__/first.png`;

		const map = await packImagesIntoZip(zip, [escape, present], 'images/');

		expect(map.has(escape)).toBe(false);
		expect(map.get(present)).toBe('images/first.png');
		// The escape attempt must NOT have created a zip entry under any name.
		expect(zip.file('passwd')).toBeNull();
	});

	it('disambiguates colliding basenames with a numeric suffix', async () => {
		// Two different team directories can legitimately host files with
		// the same basename. The exporter must keep both, not overwrite.
		const otherDir = join(UPLOADS_DIR, '__test_attachment_export_2__');
		await mkdir(otherDir, { recursive: true });
		await writeFile(join(otherDir, 'first.png'), PNG_BYTES);

		try {
			const zip = new JSZip();
			const a = `${ATTACHMENT_PREFIX}__test_attachment_export__/first.png`;
			const b = `${ATTACHMENT_PREFIX}__test_attachment_export_2__/first.png`;

			const map = await packImagesIntoZip(zip, [a, b], 'images/');

			expect(map.get(a)).toBe('images/first.png');
			expect(map.get(b)).toBe('images/first-2.png');
			expect(zip.file('images/first.png')).toBeTruthy();
			expect(zip.file('images/first-2.png')).toBeTruthy();
		} finally {
			await rm(otherDir, { recursive: true, force: true }).catch(() => {});
		}
	});
});
