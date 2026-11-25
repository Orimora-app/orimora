import { and, isNull, lt, inArray } from 'drizzle-orm';
import { ValidationError } from '../errors';
import { extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { attachments } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { getStorage } from '#lib/server/services/storage/index.ts';
import { verifyImageMagicBytes } from '#lib/server/utils/image-magic-bytes.ts';
import { sanitizeSvg } from '#lib/server/utils/svg-sanitize.ts';
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';
import { assertCanUpload, recordUpload, forgetUpload } from '#lib/server/services/storage-quota.ts';

import { firstRowOrThrow } from '#lib/server/db/index.ts';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
/** Days after which an orphaned attachment (no documentId) is purged. */
const ORPHAN_RETENTION_DAYS = 7;

/**
 * Deletes attachments that have no linked document and are older than
 * ORPHAN_RETENTION_DAYS. Also removes the file from disk.
 *
 * An attachment becomes orphaned when:
 * - The document was deleted (onDelete: set null)
 * - The upload was started but the document creation was abandoned
 */
export async function purgeOrphanedAttachments(db: Db): Promise<number> {
	const cutoff = new Date(Date.now() - ORPHAN_RETENTION_DAYS * 24 * 60 * 60 * 1000);

	const rows = await db
		.select({ id: attachments.id, url: attachments.url })
		.from(attachments)
		.where(and(isNull(attachments.documentId), lt(attachments.createdAt, cutoff)));

	if (rows.length === 0) return 0;

	const storage = getStorage();
	for (const row of rows) {
		// `url` is a public path like `/uploads/attachments/{teamId}/{file}`;
		// derive the storage key. The adapter containment-checks the key before
		// any unlink, so a traversal payload (future bug / manual DB write) can
		// never delete a file outside the uploads root. NOTE: the previous code
		// resolved against `static/` rather than the real `uploads/` root, so it
		// never actually removed the file — fixed by routing through the adapter.
		const key = row.url.replace(/^\/uploads\//, '');
		await storage.delete(key);
		// F-03-021: release the storage_objects quota slot for each purged file.
		// Tolerates legacy rows that pre-date the storage_objects backfill
		// (forgetUpload is idempotent).
		await forgetUpload(db, row.url);
	}

	const ids = rows.map((r) => r.id);
	await db.delete(attachments).where(inArray(attachments.id, ids));

	logger.info('Purged orphaned attachments', { count: rows.length });
	return rows.length;
}

// ─── Image upload core (shared by HTTP route + MCP upload_image) ───────────────
//
// Both the HTTP upload route (`/api/attachments.upload`) and the MCP
// `upload_image` tool funnel through `storeImageAttachment`, so the security-
// relevant steps — size cap, MIME allow-list, magic-byte verification (F-03-004),
// storage quota (F-03-021), disk write, and the `attachments` + `storage_objects`
// rows — live in ONE place and cannot drift between entry points.
//
// Authorization is intentionally NOT handled here: it differs per caller (the
// HTTP route checks team membership; the MCP tool checks the API-key AccessMap).
// Callers must validate that `documentId` belongs to the team and is writable
// BEFORE calling. This function trusts the already-authorized `documentId`.

/** 10 MB — matches the historical HTTP-route limit. */
export const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;

export const ALLOWED_IMAGE_MIME = new Set([
	'image/jpeg',
	'image/png',
	'image/gif',
	'image/webp',
	'image/avif',
	// SVG is accepted ONLY because every byte passes `sanitizeSvg` (DOMPurify)
	// in `storeImageAttachment` before it is persisted — same model as team
	// logos (F-03-010). Avatars deliberately stay SVG-free.
	'image/svg+xml',
]);

const EXT_TO_MIME: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.svg': 'image/svg+xml',
};

/**
 * Thrown for client-correctable validation failures (bad type, too large,
 * empty, contents-don't-match-type). Carries an HTTP status so the HTTP route
 * maps it directly; the MCP tool surfaces `.message` as a tool error. Distinct
 * from `QuotaExceededError`, which callers handle separately.
 */
export class AttachmentValidationError extends ValidationError {
	readonly code: 'empty' | 'too_large' | 'unsupported_type' | 'magic_mismatch' | 'svg_empty';
	readonly httpStatus: number;
	constructor(code: AttachmentValidationError['code'], message: string, httpStatus: number) {
		super(message);
		this.code = code;
		this.httpStatus = httpStatus;
	}
}

/**
 * Resolves the effective image MIME from the client-declared value, falling
 * back to the filename extension. Returns `null` when the result is not an
 * allowed image type. (The magic-byte check later re-validates the bytes.)
 */
export function resolveImageMime(
	declaredMime: string | undefined,
	filename: string
): string | null {
	let mime = declaredMime && ALLOWED_IMAGE_MIME.has(declaredMime) ? declaredMime : '';
	if (!mime) {
		const ext = extname(filename).toLowerCase();
		mime = EXT_TO_MIME[ext] ?? '';
	}
	return ALLOWED_IMAGE_MIME.has(mime) ? mime : null;
}

export interface StoreImageAttachmentInput {
	db: Db;
	teamId: string;
	userId: string;
	/** Already-authorized owning document, or null for an unattached upload. */
	documentId: string | null;
	bytes: Buffer;
	/** Client-declared MIME (e.g. multipart `file.type` or fetched Content-Type). */
	declaredMime?: string;
	/** Original filename — supplies the extension + the stored display `name`. */
	originalName: string;
}

export interface StoreImageAttachmentResult {
	id: string;
	url: string;
	name: string;
	contentType: string;
	size: number;
	/** True when this upload crossed the per-user soft-limit for the first time. */
	quotaNoticeIssued: boolean;
}

export interface CreateAttachmentRecordInput {
	teamId: string;
	documentId: string | null;
	createdById: string;
	name: string;
	url: string;
	contentType: string;
	size: number;
}

/**
 * Inserts an attachment row and returns its id + url. The caller owns the
 * file-on-disk lifecycle (this touches only the DB) — used by flows that have
 * already produced the bytes on disk (e.g. AI image generation), so the
 * attachments-table write stays out of the route handler.
 */
export async function createAttachmentRecord(
	db: Db,
	input: CreateAttachmentRecordInput
): Promise<{ id: string; url: string }> {
	return firstRowOrThrow(
		await db
			.insert(attachments)
			.values({
				teamId: input.teamId,
				documentId: input.documentId,
				createdById: input.createdById,
				name: input.name,
				url: input.url,
				contentType: input.contentType,
				size: input.size,
			})
			.returning({ id: attachments.id, url: attachments.url }),
		'createAttachmentRecord'
	);
}

/**
 * Validates, quota-checks, and persists an image attachment. Throws
 * `AttachmentValidationError` (client-correctable) or `QuotaExceededError`
 * (from `assertCanUpload`) — both before any disk write.
 */
export async function storeImageAttachment(
	input: StoreImageAttachmentInput
): Promise<StoreImageAttachmentResult> {
	const { db, teamId, userId, documentId, bytes, declaredMime, originalName } = input;

	if (bytes.length === 0) {
		throw new AttachmentValidationError('empty', 'File is empty', 400);
	}
	if (bytes.length > MAX_IMAGE_SIZE_BYTES) {
		throw new AttachmentValidationError('too_large', 'File exceeds 10 MB limit', 413);
	}

	const mimeType = resolveImageMime(declaredMime, originalName);
	if (!mimeType) {
		throw new AttachmentValidationError(
			'unsupported_type',
			`Unsupported type: ${declaredMime || extname(originalName) || '(unknown)'}`,
			415
		);
	}

	// F-03-021: quota guard BEFORE the expensive disk write so a quota-violating
	// upload can't even touch the FS. Lets `QuotaExceededError` propagate.
	const { noticeIssued } = await assertCanUpload(db, {
		teamId,
		userId,
		incomingBytes: bytes.length,
	});

	// F-03-004: defense-in-depth — the declared MIME and the extension are both
	// client-controlled, so re-validate against the actual leading bytes. Anything
	// disguised as an image (HTML/JS/PHP renamed to .png, …) is rejected.
	const magic = await verifyImageMagicBytes(bytes, mimeType);
	if (!magic.ok) {
		logger.warn('Attachment upload failed magic-bytes check', {
			userId,
			teamId,
			claimedMime: mimeType,
			detectedMime: 'detectedMime' in magic ? magic.detectedMime : undefined,
			reason: magic.reason,
		});
		throw new AttachmentValidationError(
			'magic_mismatch',
			`File contents do not match declared type ${mimeType}.`,
			415
		);
	}

	// F-03-010: SVGs are text and can carry scripts — strip active/external
	// content BEFORE persisting (same DOMPurify pipeline as team logos). The
	// serve route's CSP headers are defense in depth on top of this.
	let buffer = bytes;
	if (mimeType === 'image/svg+xml') {
		buffer = sanitizeSvg(buffer);
		if (buffer.length === 0) {
			throw new AttachmentValidationError(
				'svg_empty',
				'SVG appears to contain only disallowed content',
				400
			);
		}
	}

	// Force `.svg` for SVGs (the fallback would yield ".svg+xml", and a spoofed
	// foreign extension would dodge the serve route's SVG hardening headers).
	const ext =
		mimeType === 'image/svg+xml'
			? '.svg'
			: extname(originalName) || `.${mimeType.split('/')[1]}`;
	const id = randomBytes(16).toString('hex');
	const filename = `${id}${ext}`;

	const storage = getStorage();
	const key = `attachments/${teamId}/${filename}`;
	await storage.put(key, buffer, { contentType: mimeType });
	const urlPath = storage.publicUrl(key);

	// Size fields use the PERSISTED byte count (SVG sanitisation can strip
	// bytes) so `storage_objects.size_bytes` matches what lands in storage.
	// The quota was asserted with the larger pre-sanitise size — conservative.
	const attachment = firstRowOrThrow(
		await db
			.insert(attachments)
			.values({
				teamId,
				documentId,
				createdById: userId,
				name: originalName,
				url: urlPath,
				contentType: mimeType,
				size: buffer.length,
			})
			.returning(),
		'attachments.upload'
	);

	// Track in storage_objects AFTER the legacy row succeeds so a DB failure on
	// the attachment insert doesn't leave an orphan quota charge.
	await recordUpload(db, {
		teamId,
		ownerUserId: userId,
		kind: 'attachment',
		urlPath,
		sizeBytes: buffer.length,
	});

	return {
		id: attachment.id,
		url: attachment.url,
		name: attachment.name,
		contentType: mimeType,
		size: buffer.length,
		quotaNoticeIssued: noticeIssued,
	};
}

// ─── Image acquisition (for callers that take base64 / a URL, e.g. MCP) ────────

/**
 * Decodes a base64 image payload. Accepts a bare base64 string or a full
 * `data:<mime>;base64,<data>` URL. Pre-checks the encoded length so a hostile
 * payload can never force a multi-hundred-MB allocation before the size guard
 * in `storeImageAttachment` runs. Throws `AttachmentValidationError`.
 */
export function decodeBase64Image(dataBase64: string): Buffer {
	let b64 = dataBase64.trim();
	if (b64.startsWith('data:')) {
		const comma = b64.indexOf(',');
		if (comma === -1) {
			throw new AttachmentValidationError('unsupported_type', 'Malformed data URL', 415);
		}
		b64 = b64.slice(comma + 1);
	}
	// base64 encodes 3 bytes per 4 chars — reject before decoding.
	if (Math.floor((b64.length * 3) / 4) > MAX_IMAGE_SIZE_BYTES) {
		throw new AttachmentValidationError('too_large', 'Image exceeds 10 MB limit', 413);
	}
	const buf = Buffer.from(b64, 'base64');
	if (buf.length === 0) {
		throw new AttachmentValidationError('empty', 'Decoded image is empty', 400);
	}
	return buf;
}

/**
 * Reads a response body into a Buffer, aborting as soon as it exceeds `maxBytes`.
 * A `Content-Length` header can lie or be absent, so the cap is enforced on the
 * actual stream — a hostile server can't stream an unbounded body into memory.
 */
async function readBodyWithCap(response: Response, maxBytes: number): Promise<Buffer> {
	const reader = response.body?.getReader();
	if (!reader) {
		const buf = Buffer.from(await response.arrayBuffer());
		if (buf.length > maxBytes) {
			throw new AttachmentValidationError('too_large', 'Image exceeds 10 MB limit', 413);
		}
		return buf;
	}
	const chunks: Buffer[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => {});
			throw new AttachmentValidationError('too_large', 'Image exceeds 10 MB limit', 413);
		}
		chunks.push(Buffer.from(value));
	}
	return Buffer.concat(chunks);
}

/**
 * Fetches an image from a user-supplied URL behind the SSRF guard
 * (`safeOutboundFetch`: HTTPS-only, private-IP/cloud-metadata blocked,
 * connect-time IP-pinning, no redirect-following). Size is capped both via the
 * declared `Content-Length` and the actual stream. Propagates `SsrfError` for a
 * blocked target; throws `AttachmentValidationError` for HTTP/size problems.
 */
export async function fetchImageBytes(
	sourceUrl: string
): Promise<{ bytes: Buffer; contentType: string }> {
	const { response } = await safeOutboundFetch(sourceUrl, {
		timeoutMs: 10_000,
		redirect: 'error',
	});
	if (!response.ok) {
		throw new AttachmentValidationError(
			'unsupported_type',
			`Source URL returned HTTP ${response.status}`,
			415
		);
	}
	const declaredLen = Number(response.headers.get('content-length') ?? '');
	if (Number.isFinite(declaredLen) && declaredLen > MAX_IMAGE_SIZE_BYTES) {
		throw new AttachmentValidationError('too_large', 'Image exceeds 10 MB limit', 413);
	}
	const bytes = await readBodyWithCap(response, MAX_IMAGE_SIZE_BYTES);
	const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
	return { bytes, contentType };
}
