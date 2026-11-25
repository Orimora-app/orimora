import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { readFile, stat, unlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { useTestTransaction, seedTestTeam } from '../../../tests/helpers/db';
import {
	attachments,
	storageObjects,
	documentHistoryImageRefs,
} from '#lib/server/db/schema/index.ts';

// The image-by-URL path delegates to the SSRF-protected fetch; mock it so we can
// drive `fetchImageBytes` with crafted responses without real network access.
const safeOutboundFetchMock = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/utils/safe-outbound-fetch.ts', () => ({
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
import { sweepDereferencedAttachments, recordHistoryImageRefs } from './attachment-gc';
import { createDocument, persistContent } from './documents';
import { createCollection } from './collections';
import { documents } from '#lib/server/db/schema/index.ts';
import * as storageModule from './storage';
import type { StorageAdapter } from './storage';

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

	it('sanitises an uploaded SVG (scripts stripped) and forces the .svg extension', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`att-svg-${Date.now()}`, db);

		const maliciousSvg = Buffer.from(
			'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
				'<script>alert(2)</script><rect width="2" height="2" fill="red"/></svg>'
		);

		let url: string | undefined;
		try {
			// Foreign extension on purpose: the stored file must still end in .svg
			// so the serve route's SVG hardening headers always apply.
			const result = await storeImageAttachment({
				db,
				teamId: team.id,
				userId: user.id,
				documentId: null,
				bytes: maliciousSvg,
				declaredMime: 'image/svg+xml',
				originalName: 'diagram.png',
			});
			url = result.url;

			expect(result.contentType).toBe('image/svg+xml');
			expect(result.url).toMatch(
				new RegExp(`^/uploads/attachments/${team.id}/[0-9a-f]{32}\\.svg$`)
			);

			// Persisted bytes are the SANITISED output, not the original.
			const stored = (await readFile(diskPathFor(result.url))).toString('utf-8');
			expect(stored).not.toContain('<script');
			expect(stored).not.toContain('onload');
			expect(stored).toContain('<rect');
			expect(result.size).toBe(Buffer.byteLength(stored));

			// Quota row matches the persisted (post-sanitise) size.
			const [obj] = await db
				.select()
				.from(storageObjects)
				.where(eq(storageObjects.urlPath, result.url));
			expect(obj?.sizeBytes).toBe(Buffer.byteLength(stored));
		} finally {
			if (url) {
				await unlink(diskPathFor(url)).catch(() => {});
				await rm(join(process.cwd(), 'uploads', 'attachments', team.id), {
					recursive: true,
					force: true,
				}).catch(() => {});
			}
		}
	});

	it('rejects bytes that are not XML/SVG when declared as image/svg+xml', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`att-svgbad-${Date.now()}`, db);

		await expect(
			storeImageAttachment({
				db,
				teamId: team.id,
				userId: user.id,
				documentId: null,
				bytes: Buffer.from('<?php system($_GET["c"]); ?>'),
				declaredMime: 'image/svg+xml',
				originalName: 'shell.svg',
			})
		).rejects.toMatchObject({ code: 'magic_mismatch' });

		const rows = await db.select().from(attachments).where(eq(attachments.teamId, team.id));
		expect(rows).toHaveLength(0);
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

describe('sweepDereferencedAttachments (mark-and-sweep GC)', () => {
	const { getDb } = useTestTransaction();
	const HOUR = 60 * 60 * 1000;

	function docWithImage(text: string, src: string): Record<string, unknown> {
		return {
			type: 'doc',
			content: [
				{ type: 'paragraph', content: [{ type: 'text', text }] },
				{ type: 'image', attrs: { src } },
			],
		};
	}

	async function setup(label: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam(`${label}-${Date.now()}-${Math.random()}`, db);
		const col = await createCollection(db, {
			name: 'GC',
			teamId: team.id,
			createdById: user.id,
		});
		return { db, teamId: team.id, userId: user.id, collectionId: col.id };
	}

	async function insertAttachment(
		db: DbOrTx,
		teamId: string,
		userId: string,
		documentId: string | null,
		src: string
	): Promise<string> {
		const [row] = await db
			.insert(attachments)
			.values({
				teamId,
				documentId,
				createdById: userId,
				name: 'img.png',
				url: src,
				contentType: 'image/png',
				size: 1,
			})
			.returning({ id: attachments.id });
		if (!row) throw new Error('failed to insert attachment');
		return row.id;
	}

	function spyStorage(): { keys: string[]; restore: () => void; failing?: boolean } {
		const keys: string[] = [];
		const spy = vi.spyOn(storageModule, 'getStorage').mockReturnValue({
			delete: async (key: string) => {
				keys.push(key);
			},
		} as unknown as StorageAdapter);
		return { keys, restore: () => spy.mockRestore() };
	}

	async function attachmentExists(db: DbOrTx, id: string): Promise<boolean> {
		const [row] = await db
			.select({ id: attachments.id })
			.from(attachments)
			.where(eq(attachments.id, id));
		return Boolean(row);
	}

	it('marks then sweeps an attachment referenced by no document or revision', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-basic');
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'D',
		});
		const src = `/uploads/attachments/${teamId}/orphan.png`;
		const id = await insertAttachment(db, teamId, userId, doc.id, src);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			// Run 1: flagged, nothing deleted yet (two-phase).
			const r1 = await sweepDereferencedAttachments(db, { teamId, now: T0 });
			expect(r1.marked).toBe(1);
			expect(r1.deleted).toBe(0);
			expect(await attachmentExists(db, id)).toBe(true);

			// Run 2 past the 48h grace: swept (file + row).
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(1);
			expect(storage.keys).toEqual([`attachments/${teamId}/orphan.png`]);
			expect(await attachmentExists(db, id)).toBe(false);
		} finally {
			storage.restore();
		}
	});

	it('keeps an attachment still referenced by the current content', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-referenced');
		const src = `/uploads/attachments/${teamId}/live.png`;
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Live',
			content: docWithImage('body', src),
		});
		const id = await insertAttachment(db, teamId, userId, doc.id, src);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			await sweepDereferencedAttachments(db, { teamId, now: T0 });
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(0);
			expect(storage.keys).toEqual([]);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	it('keeps an attachment referenced by a different document (team-wide, cross-doc)', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-crossdoc');
		const src = `/uploads/attachments/${teamId}/shared.png`;
		// Linked to docA (no longer in its content) but pasted into docB.
		const docA = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'A',
		});
		await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'B',
			content: docWithImage('b body', src),
		});
		const id = await insertAttachment(db, teamId, userId, docA.id, src);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			await sweepDereferencedAttachments(db, { teamId, now: T0 });
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(0);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	it('keeps an attachment referenced only by a trashed (soft-deleted) document', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-trash');
		const src = `/uploads/attachments/${teamId}/in-trash.png`;
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Trash',
			content: docWithImage('body', src),
		});
		const id = await insertAttachment(db, teamId, userId, doc.id, src);
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			await sweepDereferencedAttachments(db, { teamId, now: T0 });
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(0);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	it('clears the flag when a dereferenced image reappears (undo) before grace', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-undo');
		const src = `/uploads/attachments/${teamId}/undo.png`;
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'U',
		});
		const id = await insertAttachment(db, teamId, userId, doc.id, src);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			const r1 = await sweepDereferencedAttachments(db, { teamId, now: T0 });
			expect(r1.marked).toBe(1);

			// User re-adds the image (undo).
			await db
				.update(documents)
				.set({ content: docWithImage('back', src) })
				.where(eq(documents.id, doc.id));

			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + HOUR });
			expect(r2.cleared).toBe(1);

			// Even past the original grace it is NOT deleted (clock was reset).
			const r3 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r3.deleted).toBe(0);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	it('dryRun maintains the grace clock but deletes nothing', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-dryrun');
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Dry',
		});
		const src = `/uploads/attachments/${teamId}/dry.png`;
		const id = await insertAttachment(db, teamId, userId, doc.id, src);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			const r1 = await sweepDereferencedAttachments(db, { teamId, now: T0, dryRun: true });
			expect(r1.marked).toBe(1);
			const r2 = await sweepDereferencedAttachments(db, {
				teamId,
				now: T0 + 49 * HOUR,
				dryRun: true,
			});
			expect(r2.wouldDelete).toBe(1);
			expect(r2.deleted).toBe(0);
			expect(storage.keys).toEqual([]);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	it('leaves the row intact when the file unlink fails (fail-safe)', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-failsafe');
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'F',
		});
		const src = `/uploads/attachments/${teamId}/fail.png`;
		const id = await insertAttachment(db, teamId, userId, doc.id, src);

		const T0 = 1_800_000_000_000;
		const spy = vi.spyOn(storageModule, 'getStorage').mockReturnValue({
			delete: async () => {
				throw new Error('disk gone');
			},
		} as unknown as StorageAdapter);
		try {
			await sweepDereferencedAttachments(db, { teamId, now: T0 });
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(0);
			// Row survives so the next run can retry.
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			spy.mockRestore();
		}
	});

	it('ignores orphaned rows (documentId IS NULL — handled by purgeOrphanedAttachments)', async () => {
		const { db, teamId, userId } = await setup('gc-null-doc');
		const src = `/uploads/attachments/${teamId}/orphan-null.png`;
		const id = await insertAttachment(db, teamId, userId, null, src);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			const r = await sweepDereferencedAttachments(db, { teamId, now: T0 });
			expect(r.marked).toBe(0);
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(0);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	// ── TD-3: captured-refs index protects history-only images ────────────────

	it('keeps an image that left the live content but is in the history-refs index', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-history');
		const src = `/uploads/attachments/${teamId}/history-only.png`;
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'H',
		});
		const id = await insertAttachment(db, teamId, userId, doc.id, src);

		// Content WITH the image (captures the ref), then WITHOUT (the classic
		// "added then removed" case TD-3 is about).
		await persistContent(db, doc.id, docWithImage('v1', src), 'v1');
		await persistContent(
			db,
			doc.id,
			{
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v2' }] }],
			},
			'v2'
		);

		const T0 = 1_800_000_000_000;
		const storage = spyStorage();
		try {
			const r1 = await sweepDereferencedAttachments(db, { teamId, now: T0 });
			expect(r1.marked).toBe(0);
			const r2 = await sweepDereferencedAttachments(db, { teamId, now: T0 + 49 * HOUR });
			expect(r2.deleted).toBe(0);
			expect(await attachmentExists(db, id)).toBe(true);
		} finally {
			storage.restore();
		}
	});

	it('recordHistoryImageRefs is idempotent and resolves the team from the document', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-refs-unit');
		const src = `/uploads/attachments/${teamId}/idem.png`;
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'I',
		});
		await recordHistoryImageRefs(db, doc.id, docWithImage('x', src));
		await recordHistoryImageRefs(db, doc.id, docWithImage('x', src));
		const rows = await db
			.select({ teamId: documentHistoryImageRefs.teamId })
			.from(documentHistoryImageRefs)
			.where(eq(documentHistoryImageRefs.documentId, doc.id));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.teamId).toBe(teamId);
	});

	it('history refs die with their document (cascade) so the image becomes sweepable', async () => {
		const { db, teamId, userId, collectionId } = await setup('gc-cascade');
		const src = `/uploads/attachments/${teamId}/cascade.png`;
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'C',
		});
		await recordHistoryImageRefs(db, doc.id, docWithImage('x', src));
		await db.delete(documents).where(eq(documents.id, doc.id));
		const rows = await db
			.select({ id: documentHistoryImageRefs.id })
			.from(documentHistoryImageRefs)
			.where(eq(documentHistoryImageRefs.documentId, doc.id));
		expect(rows).toHaveLength(0);
	});
});
