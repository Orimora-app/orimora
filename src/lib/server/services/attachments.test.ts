import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { readFile, stat, unlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DbOrTx } from '$lib/server/db';
import { useTestTransaction, seedTestTeam } from '../../../tests/helpers/db';
import { attachments, storageObjects } from '$lib/server/db/schema';

// The image-by-URL path delegates to the SSRF-protected fetch; mock it so we can
// drive `fetchImageBytes` with crafted responses without real network access.
const safeOutboundFetchMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/utils/safe-outbound-fetch', () => ({
	safeOutboundFetch: safeOutboundFetchMock,
}));

import {
	resolveImageMime,
	decodeBase64Image,
	fetchImageBytes,
	storeImageAttachment,
	createAttachmentRecord,
	AttachmentValidationError,
	MAX_IMAGE_SIZE_BYTES,
} from './attachments';

/** A db that throws if any method is touched — proves a branch returns before I/O. */
const noDb = new Proxy(
	{},
	{
		get() {
			throw new Error('db must not be touched on this path');
		},
	}
) as unknown as DbOrTx;

describe('resolveImageMime', () => {
	it('keeps an allowed declared MIME', () => {
		expect(resolveImageMime('image/png', 'whatever.bin')).toBe('image/png');
	});

	it('falls back to the filename extension (case-insensitive) when declared is empty', () => {
		expect(resolveImageMime('', 'Photo.JPG')).toBe('image/jpeg');
		expect(resolveImageMime(undefined, 'a.webp')).toBe('image/webp');
	});

	it('falls back to the extension when the declared MIME is not an allowed image', () => {
		// A spoofed `text/html` content-type must not win over a real .png extension.
		expect(resolveImageMime('text/html', 'evil.png')).toBe('image/png');
	});

	it('returns null for unsupported types', () => {
		expect(resolveImageMime('application/pdf', 'doc.pdf')).toBeNull();
		expect(resolveImageMime(undefined, 'noextension')).toBeNull();
	});
});

describe('decodeBase64Image', () => {
	it('decodes a bare base64 string', () => {
		expect(decodeBase64Image(Buffer.from('hello').toString('base64')).toString()).toBe('hello');
	});

	it('strips a data: URL prefix', () => {
		const dataUrl = `data:image/png;base64,${Buffer.from('hello').toString('base64')}`;
		expect(decodeBase64Image(dataUrl).toString()).toBe('hello');
	});

	it('rejects a malformed data URL (no comma)', () => {
		expect(() => decodeBase64Image('data:image/png;base64')).toThrowError(
			AttachmentValidationError
		);
	});

	it('rejects empty content', () => {
		try {
			decodeBase64Image('');
			throw new Error('expected throw');
		} catch (err) {
			expect(err).toBeInstanceOf(AttachmentValidationError);
			expect((err as AttachmentValidationError).code).toBe('empty');
		}
	});

	it('rejects an oversized payload BEFORE allocating it (pre-decode length guard)', () => {
		// Encoded length whose decoded size exceeds the cap — must be refused by the
		// cheap length pre-check, not after decoding hundreds of MB.
		const tooLong = 'A'.repeat(Math.ceil((MAX_IMAGE_SIZE_BYTES * 4) / 3) + 8);
		try {
			decodeBase64Image(tooLong);
			throw new Error('expected throw');
		} catch (err) {
			expect(err).toBeInstanceOf(AttachmentValidationError);
			expect((err as AttachmentValidationError).code).toBe('too_large');
		}
	});
});

describe('fetchImageBytes (SSRF-guarded URL fetch)', () => {
	beforeEach(() => safeOutboundFetchMock.mockReset());

	function mockResponse(response: Response): void {
		safeOutboundFetchMock.mockResolvedValue({
			response,
			validatedUrl: new URL('https://example.com/x.png'),
			resolvedIps: ['93.184.216.34'],
		});
	}

	it('returns the bytes and the bare content-type (charset stripped)', async () => {
		mockResponse(
			new Response(Buffer.from('PNGDATA'), {
				status: 200,
				headers: { 'content-type': 'image/png; charset=binary' },
			})
		);
		const { bytes, contentType } = await fetchImageBytes('https://example.com/x.png');
		expect(bytes.toString()).toBe('PNGDATA');
		expect(contentType).toBe('image/png');
		expect(safeOutboundFetchMock).toHaveBeenCalledWith(
			'https://example.com/x.png',
			expect.objectContaining({ redirect: 'error' })
		);
	});

	it('rejects a non-2xx response', async () => {
		mockResponse(new Response('nope', { status: 404 }));
		await expect(fetchImageBytes('https://example.com/missing.png')).rejects.toMatchObject({
			code: 'unsupported_type',
		});
	});

	it('rejects on an oversized declared Content-Length', async () => {
		mockResponse(
			new Response(Buffer.from('x'), {
				status: 200,
				headers: { 'content-length': String(MAX_IMAGE_SIZE_BYTES + 1) },
			})
		);
		await expect(fetchImageBytes('https://example.com/big.png')).rejects.toMatchObject({
			code: 'too_large',
		});
	});

	it('enforces the cap on the actual stream when Content-Length is absent', async () => {
		const oversized = new Uint8Array(MAX_IMAGE_SIZE_BYTES + 1024);
		const stream = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(oversized);
				c.close();
			},
		});
		// A ReadableStream body carries no Content-Length, so the stream cap (not the
		// header check) must catch it.
		mockResponse(
			new Response(stream, { status: 200, headers: { 'content-type': 'image/png' } })
		);
		await expect(fetchImageBytes('https://example.com/lies.png')).rejects.toMatchObject({
			code: 'too_large',
		});
	});
});

describe('storeImageAttachment — pre-quota validation (no DB/disk touched)', () => {
	const base = { teamId: 't1', userId: 'u1', documentId: null as string | null };

	it('rejects empty bytes', async () => {
		await expect(
			storeImageAttachment({
				db: noDb,
				...base,
				bytes: Buffer.alloc(0),
				originalName: 'a.png',
			})
		).rejects.toMatchObject({ code: 'empty' });
	});

	it('rejects oversized bytes', async () => {
		await expect(
			storeImageAttachment({
				db: noDb,
				...base,
				bytes: Buffer.alloc(MAX_IMAGE_SIZE_BYTES + 1),
				originalName: 'a.png',
			})
		).rejects.toMatchObject({ code: 'too_large' });
	});

	it('rejects an unsupported type before any quota/DB work', async () => {
		await expect(
			storeImageAttachment({
				db: noDb,
				...base,
				bytes: Buffer.from('hello'),
				declaredMime: undefined,
				originalName: 'notes.txt',
			})
		).rejects.toMatchObject({ code: 'unsupported_type' });
	});
});

describe('storeImageAttachment — full path (real DB + disk)', () => {
	const { getDb } = useTestTransaction();

	// Minimal valid 1×1 transparent PNG — passes the magic-byte check.
	const PNG_1x1 = Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
		'base64'
	);

	/** Maps the stored public URL back to its on-disk path for assert + cleanup. */
	function diskPathFor(url: string): string {
		return join(process.cwd(), url.replace(/^\//, ''));
	}

	it('writes the file, inserts the attachment + storage_objects rows, returns the URL', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`att-${Date.now()}`, db);

		let url: string | undefined;
		try {
			const result = await storeImageAttachment({
				db,
				teamId: team.id,
				userId: user.id,
				documentId: null,
				bytes: PNG_1x1,
				declaredMime: 'image/png',
				originalName: 'pixel.png',
			});
			url = result.url;

			expect(result.contentType).toBe('image/png');
			expect(result.size).toBe(PNG_1x1.length);
			expect(result.url).toMatch(
				new RegExp(`^/uploads/attachments/${team.id}/[0-9a-f]{32}\\.png$`)
			);

			// File is on disk and byte-identical.
			await expect(stat(diskPathFor(result.url))).resolves.toBeTruthy();
			expect((await readFile(diskPathFor(result.url))).equals(PNG_1x1)).toBe(true);

			// attachments row.
			const [row] = await db.select().from(attachments).where(eq(attachments.id, result.id));
			expect(row).toMatchObject({
				teamId: team.id,
				createdById: user.id,
				name: 'pixel.png',
				url: result.url,
				contentType: 'image/png',
				size: PNG_1x1.length,
			});

			// storage_objects quota row.
			const [obj] = await db
				.select()
				.from(storageObjects)
				.where(eq(storageObjects.urlPath, result.url));
			expect(obj).toMatchObject({
				teamId: team.id,
				kind: 'attachment',
				sizeBytes: PNG_1x1.length,
			});
		} finally {
			// The DB rolls back with the transaction, but the disk write does not —
			// remove the file + team dir so the test leaves nothing behind.
			if (url) {
				await unlink(diskPathFor(url)).catch(() => {});
				await rm(join(process.cwd(), 'uploads', 'attachments', team.id), {
					recursive: true,
					force: true,
				}).catch(() => {});
			}
		}
	});

	it('rejects content that fails the magic-byte check without writing a file or row', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`att-bad-${Date.now()}`, db);

		// Looks like a PNG by extension/declared type, but the bytes are not.
		await expect(
			storeImageAttachment({
				db,
				teamId: team.id,
				userId: user.id,
				documentId: null,
				bytes: Buffer.from('this is definitely not a PNG'),
				declaredMime: 'image/png',
				originalName: 'fake.png',
			})
		).rejects.toMatchObject({ code: 'magic_mismatch' });

		// No attachment row and no leftover team directory were created.
		const rows = await db.select().from(attachments).where(eq(attachments.teamId, team.id));
		expect(rows).toHaveLength(0);
		await expect(
			stat(join(process.cwd(), 'uploads', 'attachments', team.id))
		).rejects.toBeDefined();
	});
});

describe('createAttachmentRecord (route-layer write moved into the service)', () => {
	const { getDb } = useTestTransaction();

	it('inserts an attachment row and returns id + url', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('attach-rec-' + Date.now(), db);
		const url = `/uploads/attachments/${team.id}/x.png`;

		const rec = await createAttachmentRecord(db, {
			teamId: team.id,
			documentId: null,
			createdById: user.id,
			name: 'ai-generated-x.png',
			url,
			contentType: 'image/png',
			size: 123,
		});

		expect(rec.id).toBeTruthy();
		expect(rec.url).toBe(url);
		const [row] = await db
			.select({ name: attachments.name, size: attachments.size })
			.from(attachments)
			.where(eq(attachments.id, rec.id))
			.limit(1);
		expect(row?.name).toBe('ai-generated-x.png');
		expect(row?.size).toBe(123);
	});
});
