import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, fail, parseQuery } from '#lib/server/api-helpers.ts';
import {
	listDocumentsPaginated,
	listDeletedDocuments,
	type DocumentListCursor,
} from '#lib/server/services/document-queries.ts';
import {
	paginationQueryShape,
	decodeCursor,
	buildPage,
	MalformedCursorError,
	MAX_LIMIT,
} from '#lib/server/utils/cursor-pagination.ts';
import { z } from 'zod';

/**
 * F-03-013 — Cursor-paginated `documents.list`.
 *
 * Pre-fix this endpoint loaded EVERY document in the team unbounded
 * (Service supported `limit`/`offset` but the Route never passed them).
 * Pre-fix risk: a 10k-doc team triggered a full-table scan + JSON
 * serialization of 10k rows on every call — DB hot-spot + API latency
 * spike + client memory blow-up.
 *
 * Post-fix:
 *   - `?limit=` defaults to 50, max 200 (enforced by Zod, returns 400
 *     if exceeded).
 *   - `?cursor=` is opaque base64url; pass back the response's
 *     `nextCursor` for the next page. `nextCursor: null` ⇒ last page.
 *   - Sort is deterministic: `(sortOrder ASC, id ASC)`. The `id` UUID
 *     tie-break matters when two documents share a `sortOrder` (rare
 *     but possible — race-write or manual `renumberSiblings`); without
 *     it cursor-pagination would skip / duplicate rows across pages.
 *     See `DocumentListCursor` JSDoc for why `createdAt` is NOT in the
 *     sort tuple (Postgres μs vs. JS ms precision mismatch).
 *
 * Response shape (BREAKING for any external consumer that expected the
 * raw `Document[]` array — there is NO frontend caller in this codebase
 * so internal blast-radius is zero, and the prior behaviour was a
 * scaling cliff anyway):
 *   `{ items: Document[], limit: number, nextCursor: string | null }`
 *
 * Trash-mode (`?trash=true`):
 *   Returns the same wrapper shape but with a hard-capped 200-row
 *   single-page response (`nextCursor: null` always). Cursor pagination
 *   for the trash view requires its own sort-key (`deletedAt DESC`) and
 *   is left as a follow-up finding — current trash views are admin-only
 *   and bounded by the 200 cap.
 */
const querySchema = z.object({
	collectionId: z.string().uuid().optional(),
	parentDocumentId: z.string().uuid().nullable().optional(),
	trash: z.enum(['true', 'false']).optional(),
	...paginationQueryShape,
});

const cursorSchema = z.object({
	s: z.number(),
	i: z.string().uuid(),
}) satisfies z.ZodType<DocumentListCursor>;

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const {
		collectionId,
		parentDocumentId,
		trash: trashStr,
		limit,
		cursor: rawCursor,
	} = parseQuery(event, querySchema);
	const trash = trashStr === 'true';

	if (trash) {
		// Trash view: hard-cap and return paginated wrapper for shape
		// consistency. See JSDoc above for the follow-up note.
		const allDeleted = await listDeletedDocuments(event.locals.db, {
			userId: user.id,
			teamId: user.teamId,
			isSystemAdmin: user.isSystemAdmin ?? false,
		});
		const items = allDeleted.slice(0, MAX_LIMIT);
		return ok({ items, limit: MAX_LIMIT, nextCursor: null });
	}

	let cursor: DocumentListCursor | undefined;
	if (rawCursor) {
		try {
			cursor = decodeCursor(rawCursor, cursorSchema);
		} catch (err) {
			if (err instanceof MalformedCursorError) {
				return fail(err.message, 400);
			}
			throw err;
		}
	}

	const rows = await listDocumentsPaginated(event.locals.db, user.teamId, {
		collectionId,
		parentDocumentId,
		limit,
		cursor,
		// H-2: never page documents from restricted collections the caller
		// cannot read into the result set.
		access: {
			userId: user.id,
			teamId: user.teamId,
			isSystemAdmin: user.isSystemAdmin ?? false,
		},
	});

	const page = buildPage(rows, limit, (row) => ({
		s: row.sortOrder,
		i: row.id,
	}));

	return ok(page);
};
