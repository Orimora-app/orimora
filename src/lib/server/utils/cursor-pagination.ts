/**
 * Cursor-based pagination helper (F-03-013).
 *
 * Why cursor over offset:
 *   - Stable under concurrent inserts/deletes — offset-pagination skips
 *     rows when items are deleted (page N skips into page N+1) and
 *     duplicates them when items are inserted at the head.
 *   - O(log n) per page via the sort-key index, instead of O(n) which
 *     offset becomes (Postgres scans + discards `offset` rows for every
 *     page request — page 100 of a 10k-row table reads 10k × 100 / 2
 *     rows worst-case).
 *   - Cleaner public API: opaque token vs. exposed offset integer that
 *     leaks dataset size.
 *
 * Why opaque base64url tokens (not raw `?after_id=...`):
 *   - Lets us evolve the cursor schema (add fields, change tie-break
 *     ordering) without breaking client URLs — the client only round-
 *     trips an opaque string.
 *   - Stops third-party callers from constructing arbitrary cursors and
 *     bypassing limit caps via `?cursor=<crafted>`. Malformed / outdated
 *     cursors are explicitly rejected with `MalformedCursorError`.
 *
 * Why we DON'T sign / HMAC the cursor:
 *   - Rows are already team-scoped at the query layer (`WHERE team_id =
 *     actor.teamId`). A forged cursor at best lets the client jump
 *     within their own team's already-readable rows; it cannot leak
 *     cross-team data, only cause empty pages or misordered slices.
 *   - HMAC adds a signing-secret-rotation problem (every cursor in
 *     flight at rotation time becomes invalid) for no real defense gain.
 *
 * Non-goals:
 *   - This helper does NOT implement bidirectional pagination
 *     (`startCursor` + `endCursor` à la Relay). All current consumers
 *     are forward-only ("load more" feeds + admin lists). Add the
 *     reverse direction when a real consumer needs it; YAGNI for now.
 *   - It does NOT support arbitrary multi-column sort keys at runtime.
 *     Each consumer specifies its sort tuple at compile time via the
 *     generic `TCursor` payload type — see `documents.list` for the
 *     canonical example. This keeps the helper small (no SQL builder
 *     reflection) and lets each consumer pick its own tie-break field.
 */

import { z } from 'zod';
import { ValidationError } from '../errors';

/** Default page size when the caller passes no `limit`. */
export const DEFAULT_LIMIT = 50;

/** Hard cap; callers requesting more get an HTTP 400. Aligned with the
 *  audit-budget of "max 200 rows per request" for list endpoints. */
export const MAX_LIMIT = 200;

/**
 * Zod schema fragment to splice into a route's `querySchema`.
 *
 * Use as:
 * ```ts
 * const querySchema = z.object({
 *   ...paginationQueryShape,
 *   collectionId: z.string().uuid().optional(),
 * });
 * ```
 *
 * `limit` is `coerce`d because URL query strings are always strings.
 */
export const paginationQueryShape = {
	limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
	cursor: z.string().min(1).max(2048).optional(),
} as const;

/**
 * Thrown when a cursor is malformed (bad base64, bad JSON, missing
 * fields, or fails the consumer-supplied validator). Routes catch this
 * and return 400.
 *
 * We do NOT distinguish "malformed" from "validator-rejected" in the
 * public error message — both look identical to a caller and exposing
 * the difference would help cursor-fuzzing.
 */
export class MalformedCursorError extends ValidationError {
	constructor(reason?: string) {
		// `cause` keeps the underlying reason for server-side logs without
		// leaking it through `error.message` to the API consumer.
		super('Invalid pagination cursor.', reason ? { cause: new Error(reason) } : undefined);
	}
}

/**
 * Encodes an arbitrary JSON-serialisable cursor payload to a URL-safe
 * opaque string. Round-trips losslessly with `decodeCursor`.
 */
export function encodeCursor<TCursor>(payload: TCursor): string {
	const json = JSON.stringify(payload);
	// `Buffer.from(...).toString('base64url')` produces URL-safe output
	// without padding (`=`) — safe to drop into a query string verbatim.
	return Buffer.from(json, 'utf8').toString('base64url');
}

/**
 * Decodes an opaque cursor string. Validates the decoded payload via
 * a Zod schema so consumers cannot accidentally trust a partially-
 * shaped object that happened to round-trip JSON.
 *
 * Throws `MalformedCursorError` for any failure (bad encoding, bad
 * JSON, schema mismatch). The original error is attached as `cause`
 * for server logs but never exposed via `error.message`.
 */
export function decodeCursor<TCursor>(encoded: string, schema: z.ZodType<TCursor>): TCursor {
	let decoded: string;
	try {
		decoded = Buffer.from(encoded, 'base64url').toString('utf8');
	} catch (err) {
		throw new MalformedCursorError(err instanceof Error ? err.message : 'base64url decode');
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(decoded);
	} catch (err) {
		throw new MalformedCursorError(err instanceof Error ? err.message : 'JSON parse');
	}

	const result = schema.safeParse(parsed);
	if (!result.success) {
		throw new MalformedCursorError(result.error.issues[0]?.message);
	}
	return result.data;
}

export interface PaginatedResponse<TItem> {
	/** The page of items, in the consumer's sort order. */
	items: TItem[];
	/** Total page size — useful for clients to detect "fewer than asked → last page". */
	limit: number;
	/**
	 * Opaque base64url token to pass back as `?cursor=` for the next
	 * page. `null` indicates the last page (no more rows). Always
	 * present in the response shape so clients never have to handle
	 * two distinct response shapes (last page vs. has-more).
	 */
	nextCursor: string | null;
}

/**
 * Builds a paginated response from a query result that was fetched with
 * `limit + 1` (the "look-ahead" trick): if the query returned exactly
 * `limit + 1` rows, there's a next page; we drop the extra row and
 * encode its sort-key as `nextCursor`. Otherwise this is the last page.
 *
 * The look-ahead trick avoids a separate `COUNT(*)` query (which would
 * defeat the O(log n) advantage of cursor pagination on large tables).
 *
 * @param rows  fetched rows, length up to `limit + 1`
 * @param limit page size requested by the caller
 * @param cursorFromRow function that extracts the sort-key tuple from
 *                      the LAST row of the page (i.e. `rows[limit - 1]`)
 *                      and encodes it. Called only when there IS a next
 *                      page, so consumers don't pay encoding cost on
 *                      last-page responses.
 */
export function buildPage<TItem, TCursor>(
	rows: TItem[],
	limit: number,
	cursorFromRow: (row: TItem) => TCursor
): PaginatedResponse<TItem> {
	const hasMore = rows.length > limit;
	const items = hasMore ? rows.slice(0, limit) : rows;
	// `hasMore` implies the slice has > 0 entries, so the indexed access is
	// safe — but `noUncheckedIndexedAccess` widens it to `TItem | undefined`.
	const lastItem = hasMore ? (items[items.length - 1] ?? null) : null;
	const nextCursor = lastItem !== null ? encodeCursor(cursorFromRow(lastItem)) : null;
	return { items, limit, nextCursor };
}
