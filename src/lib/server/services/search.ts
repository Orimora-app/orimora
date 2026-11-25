import { sql } from 'drizzle-orm';
import DOMPurify from 'isomorphic-dompurify';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { resolveDocumentReadFilter, type ReadAccessContext } from './access-control';
import { buildAllTagsPredicate, mergeTagFilters } from './tag-filter';

/**
 * Strip all HTML except `<b>` and `<mark>` tags produced by `ts_headline`.
 *
 * F-14-003: the previous regex approach correctly handled all tested edge-cases
 * (malformed tags, double-encoded entities, `<<b>script>` injection attempts)
 * but was fragile against future `ts_headline` changes or corner-cases in
 * deeply-malformed HTML. DOMPurify with a tight allowlist is the idiomatic
 * defense-in-depth replacement — same runtime behaviour for well-formed input,
 * stronger guarantees for adversarial input.
 */
function sanitizeSnippet(raw: string | null): string | null {
	if (!raw) return null;
	return DOMPurify.sanitize(raw, { ALLOWED_TAGS: ['b', 'mark'], ALLOWED_ATTR: [] });
}

export interface SearchResult {
	id: string;
	title: string;
	emoji: string | null;
	collectionId: string | null;
	collectionName: string | null;
	publishedAt: Date | null;
	updatedAt: Date;
	/** Short headline snippet with <mark> tags */
	snippet: string | null;
}

export interface SearchOptions {
	/** Legacy single-tag filter (by name, case-insensitive). Merged with `tagNames`. */
	tagName?: string;
	/**
	 * Multi-tag AND filter: results carry **all** of these tag names (case-
	 * insensitive). Combined with `tagName` into one deduped list, so a document
	 * must match every requested tag — the "users in department A *and* B" query.
	 */
	tagNames?: string[];
	collectionId?: string;
	/** 'published' | 'draft' | undefined = all */
	status?: 'published' | 'draft';
	limit?: number;
	/**
	 * A3-H-8: restricted-collection read context. When set (and not a system
	 * admin), results are filtered to documents the actor may read. Omitting it
	 * (system/internal callers) searches everything — pass it for every
	 * user-facing search surface.
	 */
	access?: ReadAccessContext;
}

/**
 * Bilingual full-text search (English + German `tsvector`) plus pg_trgm
 * `word_similarity` for fuzzy matches (K.07). Requires extension `pg_trgm`
 * (migration `0021_pg_trgm`) and the two FTS GIN indexes (`documents_fts_gin`
 * 0075, `documents_fts_de_gin` 0078).
 *
 * The `documents` table is intentionally NOT aliased so the canonical
 * restricted-collection read predicate (`buildDocumentReadAccessPredicate`,
 * which references the `documents` table directly) can be ANDed into the WHERE
 * without forking a parallel alias-specific copy of the security logic (A3-H-8).
 * The GIN FTS index matches regardless of the column qualifier.
 */
export async function searchDocuments(
	db: Db,
	teamId: string,
	query: string,
	options: SearchOptions = {}
): Promise<SearchResult[]> {
	const { tagName, tagNames, collectionId, status, limit = 20, access } = options;
	const q = query.trim();

	const tagPredicate = buildAllTagsPredicate(teamId, mergeTagFilters(tagName, tagNames));

	if (!q && !tagPredicate && !collectionId && !status) return [];

	// Bilingual FTS: index & query with BOTH the English and German configs so
	// content is found in either language with proper stemming / stop-word
	// handling. The two `to_tsvector` expressions MUST match the GIN indexes
	// (`documents_fts_gin` 0075 / `documents_fts_de_gin` 0078) character-for-
	// character, or the planner falls back to a sequential scan (A3-H-19).
	const docVecEn = sql`to_tsvector('english', coalesce(documents.title, '') || ' ' || coalesce(documents.text, ''))`;
	const docVecDe = sql`to_tsvector('german', coalesce(documents.title, '') || ' ' || coalesce(documents.text, ''))`;
	const qEn = sql`plainto_tsquery('english', ${q})`;
	const qDe = sql`plainto_tsquery('german', ${q})`;
	const docSlice = sql`lower(left(coalesce(documents.title, '') || ' ' || coalesce(documents.text, ''), 8000))`;

	// Rank = best of the two language ranks (GREATEST, not sum — a term that
	// stems in both dictionaries must not be double-rewarded) plus the unchanged
	// pg_trgm fuzzy bonus.
	const rankExpr = q
		? sql`(
				GREATEST(
					COALESCE(ts_rank(${docVecEn}, ${qEn}), 0),
					COALESCE(ts_rank(${docVecDe}, ${qDe}), 0)
				)
				+ CASE
						WHEN char_length(trim(${q})) >= 3 THEN
							GREATEST(0, word_similarity(lower(${q}), ${docSlice}) - 0.22)
						ELSE 0
					END
			)`
		: sql`0`;

	const headlineOpts = sql`'MaxWords=20, MinWords=5, ShortWord=3, HighlightAll=false, MaxFragments=1, FragmentDelimiter=" … "'`;
	// Highlight with the config that actually matched (German first), so word
	// boundaries are correct for the matched language; fall back to a plain slice.
	const snippetExpr = q
		? sql`CASE
				WHEN ${docVecDe} @@ ${qDe} THEN ts_headline('german', coalesce(documents.text, ''), ${qDe}, ${headlineOpts})
				WHEN ${docVecEn} @@ ${qEn} THEN ts_headline('english', coalesce(documents.text, ''), ${qEn}, ${headlineOpts})
				ELSE left(coalesce(documents.text, ''), 220)
			END`
		: sql`NULL`;

	const textMatchExpr = q
		? sql`(
				${docVecEn} @@ ${qEn}
				OR ${docVecDe} @@ ${qDe}
				OR documents.title ILIKE ${'%' + q + '%'}
				OR (
					char_length(trim(${q})) >= 3
					AND word_similarity(lower(${q}), ${docSlice}) >= 0.38
				)
			)`
		: sql`TRUE`;

	const accessPredicate = await resolveDocumentReadFilter(db, access);

	const rows = await db.execute(sql`
		SELECT
			documents.id,
			documents.title,
			documents.emoji,
			documents.collection_id,
			c.name AS collection_name,
			documents.published_at,
			documents.updated_at,
			${snippetExpr} AS snippet,
			${rankExpr} AS _rank
		FROM documents
		LEFT JOIN collections c ON c.id = documents.collection_id
		WHERE documents.team_id = ${teamId}
		  AND documents.deleted_at IS NULL
		  AND documents.archived_at IS NULL
		  ${tagPredicate ? sql`AND ${tagPredicate}` : sql``}
		  ${collectionId ? sql`AND documents.collection_id = ${collectionId}` : sql``}
		  ${status === 'published' ? sql`AND documents.published_at IS NOT NULL` : sql``}
		  ${status === 'draft' ? sql`AND documents.published_at IS NULL` : sql``}
		  ${q ? sql`AND ${textMatchExpr}` : sql``}
		  ${accessPredicate ? sql`AND ${accessPredicate}` : sql``}
		ORDER BY ${q ? sql`_rank DESC,` : sql``}
			documents.updated_at DESC
		LIMIT ${limit}
	`);

	return (rows as unknown[]).map((row: unknown) => {
		const r = row as Record<string, unknown>;
		return {
			id: r.id as string,
			title: (r.title as string | null) ?? 'Untitled',
			emoji: r.emoji as string | null,
			collectionId: r.collection_id as string | null,
			collectionName: r.collection_name as string | null,
			publishedAt: r.published_at ? new Date(r.published_at as string) : null,
			updatedAt: new Date(r.updated_at as string),
			snippet: sanitizeSnippet(r.snippet as string | null),
		};
	});
}
