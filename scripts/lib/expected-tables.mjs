/**
 * Schema-introspection helper used by the migration runner and CI checks.
 *
 * Source-of-truth: the Drizzle TypeScript schema files under
 * `src/lib/server/db/schema/`. Every `pgTable('<name>', { ... })` invocation
 * declares one physical PostgreSQL table that MUST exist after all migrations
 * have been applied. We extract that set without importing the TS modules so
 * this file works in plain Node ESM without a build step (the migration
 * runner has no transpiler available at deploy time).
 *
 * Why parsing instead of `await import(...)`:
 *   - Importing the schema would require `tsx` at runtime in production, plus
 *     pulling in Drizzle which loads `postgres-js` and tries to connect.
 *   - The regex below covers every form Drizzle accepts:
 *       pgTable('foo', { ... })
 *       pgTable('foo_bar', { ... })
 *       pgTable("foo", { ... })
 *   - Names are PostgreSQL identifiers and we never use template literals or
 *     dynamic strings as table names — verified by grep.
 *
 * Returns a sorted, deduplicated array (stable for snapshot tests).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCHEMA_DIR = join(__dirname, '..', '..', 'src', 'lib', 'server', 'db', 'schema');

const TABLE_RE = /pgTable\(\s*['"`]([a-z_][a-z0-9_]*)['"`]/g;

/**
 * Parse a single TypeScript schema file and return all `pgTable` names.
 *
 * Exported for unit-tests so the regex can be exercised without filesystem
 * setup.
 *
 * @param {string} source - file contents
 * @returns {string[]}
 */
export function extractTableNamesFromSource(source) {
	const out = [];
	for (const match of source.matchAll(TABLE_RE)) {
		const name = match[1];
		if (name) out.push(name);
	}
	return out;
}

/**
 * Walk the schema directory and return every table name declared via
 * `pgTable(...)`.
 *
 * @param {string} [schemaDir] - override for tests
 * @returns {string[]} sorted unique list
 */
export function getExpectedTables(schemaDir = DEFAULT_SCHEMA_DIR) {
	const files = readdirSync(schemaDir).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
	const set = new Set();
	for (const file of files) {
		const source = readFileSync(join(schemaDir, file), 'utf-8');
		for (const name of extractTableNamesFromSource(source)) {
			set.add(name);
		}
	}
	return [...set].sort();
}

/**
 * Compute the set of expected tables that are missing from a snapshot of
 * physically-present tables (typically queried from
 * `pg_tables WHERE schemaname='public'`).
 *
 * Pure function for testability — the caller is responsible for fetching the
 * actual DB-side set.
 *
 * @param {Set<string> | Iterable<string>} dbTables
 * @param {Iterable<string>} expected
 * @returns {string[]} missing names in the order they appear in `expected`
 */
export function diffMissingTables(dbTables, expected) {
	const dbSet = dbTables instanceof Set ? dbTables : new Set(dbTables);
	const out = [];
	for (const t of expected) {
		if (!dbSet.has(t)) out.push(t);
	}
	return out;
}

/**
 * Curated list of (table, column) pairs that the runner asserts at deploy
 * time. We extend it whenever a non-idempotent migration ships, so the
 * F-12-014 "hash recorded, DDL never landed" drift is caught at boot
 * instead of at runtime from a 42703 PostgresError.
 *
 * The list is intentionally narrow: only columns from migrations that
 * historically did NOT use IF NOT EXISTS, or columns that have been
 * observed to drift in practice. Auto-extracting every column from every
 * pgTable() would be noisy (most columns belong to clean
 * CREATE-TABLE-IF-NOT-EXISTS migrations covered by the table-level check).
 *
 * To add: append `{ table, column }` and ensure the corresponding repair
 * migration uses ADD COLUMN IF NOT EXISTS so the check can recover.
 *
 * @returns {Array<{ table: string, column: string }>}
 */
export function getCriticalColumns() {
	return [
		// 0037 — non-idempotent ALTER, no IF NOT EXISTS in the original.
		{ table: 'team_llm_configs', column: 'max_tokens' },
		// 0038 — non-idempotent ALTER, no IF NOT EXISTS in the original.
		{ table: 'webhook_deliveries', column: 'request_headers' },
		{ table: 'webhook_deliveries', column: 'response_headers' },
		// 0039 — non-idempotent ALTER for the groups-as-roles migration.
		{ table: 'users', column: 'is_system_admin' },
		{ table: 'groups', column: 'is_system' },
		{ table: 'groups', column: 'description' },
		{ table: 'groups', column: 'color' },
		// 0040-0045 were authored with IF NOT EXISTS and are covered by the
		// table-level check, but we anchor a few high-value columns here so
		// a future revert in those files surfaces immediately.
		{ table: 'collections', column: 'is_restricted' },
		{ table: 'teams', column: 'inbox_collection_id' },
		{ table: 'teams', column: 'journal_collection_id' },
		{ table: 'teams', column: 'gamification_points_expiry_days' },
	];
}

/**
 * Given the result of a single `information_schema.columns` query for
 * (table_schema='public'), return the (table, column) pairs from the
 * expected list that are physically missing.
 *
 * Pure for testability. Caller supplies a Set of "table.column" keys.
 *
 * @param {Set<string> | Iterable<string>} dbColumnKeys -- "table.column"
 * @param {Iterable<{ table: string, column: string }>} expected
 * @returns {Array<{ table: string, column: string }>}
 */
export function diffMissingColumns(dbColumnKeys, expected) {
	const dbSet = dbColumnKeys instanceof Set ? dbColumnKeys : new Set(dbColumnKeys);
	const out = [];
	for (const c of expected) {
		if (!dbSet.has(`${c.table}.${c.column}`)) out.push(c);
	}
	return out;
}

/**
 * A3-M-32: columns whose TYPE was changed by a historically non-idempotent
 * `ALTER TABLE ... ALTER COLUMN ... SET DATA TYPE`. The existence-only column
 * check (above) cannot see a stamped-but-unapplied type change (e.g. a
 * `json`/`text[]` column that should now be `jsonb`), so we assert the
 * `information_schema.columns.data_type` for these explicitly.
 *
 * `expectedType` is the lowercase `information_schema` data_type (e.g. 'jsonb').
 *
 * @returns {Array<{ table: string, column: string, expectedType: string }>}
 */
export function getTypeChangedColumns() {
	return [
		// Migrated from a non-jsonb type → jsonb. A stamped-but-unapplied ALTER
		// would silently leave the old type and break JSON queries/writes.
		{ table: 'webhooks', column: 'events', expectedType: 'jsonb' },
		{ table: 'notification_preferences', column: 'muted_types', expectedType: 'jsonb' },
		{ table: 'webauthn_credentials', column: 'transports', expectedType: 'jsonb' },
	];
}

/**
 * Given a map of "table.column" → information_schema data_type, return the
 * expected columns whose actual type does NOT match. A MISSING column is not
 * flagged here — that is diffMissingColumns' job; this only catches a column
 * that exists with the WRONG type.
 *
 * Pure for testability.
 *
 * @param {Map<string,string> | Iterable<[string,string]>} dbColumnTypes
 * @param {Iterable<{ table: string, column: string, expectedType: string }>} expected
 * @returns {Array<{ table: string, column: string, expectedType: string, actualType: string }>}
 */
export function diffWrongTypeColumns(dbColumnTypes, expected) {
	const map = dbColumnTypes instanceof Map ? dbColumnTypes : new Map(dbColumnTypes);
	const out = [];
	for (const c of expected) {
		const actualType = map.get(`${c.table}.${c.column}`);
		if (actualType !== undefined && actualType !== c.expectedType) {
			out.push({ ...c, actualType });
		}
	}
	return out;
}
