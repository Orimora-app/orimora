import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail, toServiceActor, mapAppError } from '#lib/server/api-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import { hasScope } from '#lib/server/services/api-keys.ts';
import {
	serviceActorForApiKey,
	assertResourceAccess,
} from '#lib/server/services/access-control.ts';
import {
	loadAccessMap,
	resolveDocumentAccess,
	canWrite,
} from '#lib/server/services/api-key-access.ts';
import { QuotaExceededError } from '#lib/server/services/storage-quota.ts';
import {
	storeImageAttachment,
	AttachmentValidationError,
	MAX_IMAGE_SIZE_BYTES,
} from '#lib/server/services/attachments.ts';

/** SvelteKit needs this to accept multipart bodies up to our limit. */
export const config = { bodySizeLimit: 12 * 1024 * 1024 };

// F-03-011 — disk + DB write per call, 10 MB body. Disk fill / I/O is the
// real risk; 30/min × 10 MB = 300 MB/min upper bound per user. The global
// 100/min API limit alone would let a hostile user fill 1 GB/min.
const UPLOAD_RATE_LIMIT_MAX = 30;
const UPLOAD_RATE_LIMIT_WINDOW_SEC = 60;

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const db = event.locals.db;
	const apiKey = event.locals.apiKey;

	// Uploading is a write — an API key needs write scope (a read-only key must
	// not create attachments). Per-document authorization happens below once a
	// target document is known.
	if (apiKey && !hasScope(apiKey, 'write')) {
		return fail('API key lacks write scope', 403);
	}

	const limit = await checkRateLimit(`upload:attachment:${user.id}`, {
		max: UPLOAD_RATE_LIMIT_MAX,
		window: UPLOAD_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Upload rate limit exceeded. Max ${UPLOAD_RATE_LIMIT_MAX} uploads per minute.`,
			429
		);
	}

	const contentType = event.request.headers.get('content-type') ?? '';
	if (!contentType.includes('multipart/form-data')) {
		return fail('Expected multipart/form-data', 400);
	}

	let formData: FormData;
	try {
		formData = await event.request.formData();
	} catch {
		return fail('Failed to parse form data – file may exceed size limit', 400);
	}

	const file = formData.get('file');
	const rawDocumentId = formData.get('documentId');

	if (!(file instanceof File)) return fail('Missing file field', 400);
	if (file.size === 0) return fail('File is empty', 400);
	// Early reject before reading the body into memory; the service re-checks the
	// actual byte length defensively.
	if (file.size > MAX_IMAGE_SIZE_BYTES) return fail('File exceeds 10 MB limit', 413);

	// Authorization: attaching to a document is a WRITE on that document. Enforce
	// the same Model-A contract as the other write surfaces — capability +
	// per-resource ACL (cookie and API key alike, via assertResourceAccess, which
	// also enforces team isolation as NOT_FOUND), plus the API key's accessMap
	// collection scope. Closes the prior gap where any team member / any-scope key
	// could attach to a document it could not write.
	let documentId: string | null = null;
	if (typeof rawDocumentId === 'string' && rawDocumentId) {
		const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
		if (!UUID_RE.test(rawDocumentId)) return fail('Invalid documentId', 400);

		const actor = apiKey ? await serviceActorForApiKey(db, apiKey) : toServiceActor(event);
		try {
			await assertResourceAccess(
				db,
				actor,
				{ kind: 'document', id: rawDocumentId },
				'write',
				{
					capability: 'document.create',
				}
			);
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return fail(denied.message, denied.status);
			throw err;
		}

		if (apiKey) {
			const [doc] = await db
				.select({ collectionId: documents.collectionId })
				.from(documents)
				.where(and(eq(documents.id, rawDocumentId), eq(documents.teamId, user.teamId)))
				.limit(1);
			if (!doc) return fail('Document not found or access denied', 404);
			const accessMap = await loadAccessMap(db, apiKey);
			if (!canWrite(resolveDocumentAccess(accessMap, rawDocumentId, doc.collectionId))) {
				return fail('API key cannot write to this document', 403);
			}
		}
		documentId = rawDocumentId;
	}

	const buffer = Buffer.from(await file.arrayBuffer());

	try {
		const result = await storeImageAttachment({
			db,
			teamId: user.teamId,
			userId: user.id,
			documentId,
			bytes: buffer,
			declaredMime: file.type,
			originalName: file.name,
		});

		return ok(
			{ url: result.url, id: result.id, name: result.name },
			200,
			result.quotaNoticeIssued
				? { storageNotice: { scope: 'user', state: 'warn' } }
				: undefined
		);
	} catch (err) {
		if (err instanceof QuotaExceededError) {
			return fail(err.status.hint, 413, {
				code: 'storage_quota_exceeded',
				scope: err.scope,
				usedBytes: err.status.usedBytes,
				quotaBytes: err.status.quotaBytes,
				incomingBytes: err.status.incomingBytes,
			});
		}
		if (err instanceof AttachmentValidationError) {
			return fail(err.message, err.httpStatus);
		}
		throw err;
	}
};
