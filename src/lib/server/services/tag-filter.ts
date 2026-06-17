import { sql, type SQL } from 'drizzle-orm';

/**
 * SQL predicate asserting a `documents` row carries **all** of the given tags
 * (AND semantics), case-insensitive and team-scoped. Returns `null` for an
 * empty/blank list so callers can skip it entirely.
 *
 * One correlated `EXISTS` per tag — *not* an `INNER JOIN document_tags`:
 *
 * - **AND, not OR.** A join with `t.name IN (a, b)` matches a document with
 *   *either* tag and (without `GROUP BY … HAVING count = N`) fans the row out
 *   once per matching tag. Stacked `EXISTS` clauses require every tag to be
 *   present without touching the SELECT/rank shape.
 * - **Pagination-safe.** No row multiplication, so `LIMIT`/`OFFSET` and the
 *   FTS `_rank` ordering stay correct.
 * - **IDOR-safe.** Correlated on `documents.id`, it ANDs alongside the
 *   restricted-collection access predicate instead of bypassing it via the join.
 *
 * Correlates on the bare `documents` table (no alias), which both the search
 * service (`FROM documents`) and the document-list service (`from(documents)`)
 * expose — so the "has all these tags" rule lives in exactly one place.
 *
 * Tag names are stored lowercased; we lowercase the input in JS and compare
 * with `lower(t.name)` as belt-and-suspenders.
 */
export function buildAllTagsPredicate(teamId: string, tagNames: readonly string[]): SQL | null {
	const names = [...new Set(tagNames.map((t) => t.trim().toLowerCase()).filter(Boolean))];
	if (names.length === 0) return null;
	const clauses = names.map(
		(name) =>
			sql`EXISTS (SELECT 1 FROM document_tags dt JOIN tags t ON t.id = dt.tag_id WHERE dt.document_id = documents.id AND t.team_id = ${teamId} AND lower(t.name) = ${name})`
	);
	return sql.join(clauses, sql` AND `);
}

/**
 * Normalise the singular `tag` and plural `tags` filter inputs into one deduped
 * list. Keeps the legacy single-tag option working everywhere while the new
 * multi-tag AND filter is expressed as an array — callers pass both and let this
 * merge them.
 */
export function mergeTagFilters(tag?: string, tags?: readonly string[]): string[] {
	const merged = [...(tags ?? []), ...(tag ? [tag] : [])];
	return [...new Set(merged.map((t) => t.trim().toLowerCase()).filter(Boolean))];
}
