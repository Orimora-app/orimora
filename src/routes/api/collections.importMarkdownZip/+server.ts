import { error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';

/** Large ZIP uploads (default body limit is too small). */
export const config = {
	bodySizeLimit: 20 * 1024 * 1024,
};
import {
	requireCapabilityUser,
	capabilityUserFromLocals,
	ok,
	fail,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { logger } from '#lib/server/logger.ts';
import { findCollection } from '#lib/server/services/collections.ts';
import { importMarkdownZipToCollection } from '#lib/server/services/collection-import-zip.ts';
import { z } from 'zod';

const fieldSchema = z.object({
	collectionId: z.string().uuid(),
});

/**
 * Pkg-03 reference response shape (closes F-03-016):
 *
 *   - 4xx body-validation / preconditions / quota → `fail(msg, status)`
 *     (canonical `{ ok: false, error }` shape from `api-helpers.ts`).
 *   - 4xx resource-level (`403` not allowed, `404` not found) →
 *     `throw error(...)` — consistent with `mapAppError`
 *     and every other migrated route in the package. SvelteKit
 *     renders the standard error response; clients that branch on
 *     `response.ok` already handle both shapes.
 *   - 2xx success → `ok(data)` (canonical `{ ok: true, data }`).
 *   - 5xx unexpected → `throw error(500, generic)` + server-side
 *     structured log (see F-03-017 hardening below).
 *
 * Pre-fix this route mixed inline `json({ ok: false, error })` calls
 * with `throw error()` and `json({ ok: true, data })` — three response
 * conventions in one handler. The audit's Q-17 lessons-learned check
 * (April → May regression) flagged it explicitly.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireCapabilityUser(event);
	const cu = capabilityUserFromLocals(event.locals);

	const ct = event.request.headers.get('content-type') ?? '';
	if (!ct.includes('multipart/form-data')) {
		return fail('Expected multipart/form-data');
	}

	const form = await event.request.formData();
	const collectionIdRaw = form.get('collectionId');
	const file = form.get('file');

	const parsed = fieldSchema.safeParse({
		collectionId: typeof collectionIdRaw === 'string' ? collectionIdRaw : '',
	});
	if (!parsed.success) return fail('Invalid collectionId');

	if (!(file instanceof File)) return fail('Missing file');

	const collection = await findCollection(event.locals.db, parsed.data.collectionId, user.teamId);
	if (!collection) throw error(404, 'Collection not found');

	if (!can(cu, 'document.create')) throw error(403, 'Not allowed');

	const buf = await file.arrayBuffer();

	try {
		const result = await importMarkdownZipToCollection(
			event.locals.db,
			user.teamId,
			parsed.data.collectionId,
			user.id,
			buf
		);
		return ok(result);
	} catch (e) {
		const msg = e instanceof Error ? e.message : 'Import failed';
		if (msg === 'ZIP_TOO_LARGE') {
			return fail('ZIP too large (max ~18 MB)', 413);
		}
		// F-03-017: never reflect internal error messages back to the client.
		// Pre-fix this route used `throw error(500, msg)` — leaking arbitrary
		// strings (file paths, postgres column hints, parser exceptions,
		// stack-trace fragments depending on which library threw). We log
		// the full detail server-side for forensics and return a generic
		// message so the response surface is stable + non-informative.
		logger.error('importMarkdownZipToCollection failed', {
			error: msg,
			stack: e instanceof Error ? e.stack : undefined,
			teamId: user.teamId,
			userId: user.id,
			collectionId: parsed.data.collectionId,
			byteLength: buf.byteLength,
		});
		throw error(500, 'Import failed — see server logs for details');
	}
};
