/**
 * Unit tests for the migration tooling (`scripts/lib/expected-tables.mjs`)
 * driving the F-12-014 drift-detection pre/post-checks in `run-migrations.mjs`.
 *
 * Tested in isolation — the parser is a pure function over file contents, the
 * diff helper is a set-difference, and `getExpectedTables` is exercised
 * against the live schema directory to make sure adding a `pgTable(...)` to a
 * new schema file is automatically picked up without code changes.
 *
 * Located under `src/` so vitest's default include glob picks it up. The
 * helper itself lives in `scripts/lib/` because it must be importable from
 * the deploy-time migration runner without a TypeScript build step.
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	extractTableNamesFromSource,
	getExpectedTables,
	diffMissingTables,
	getCriticalColumns,
	diffMissingColumns,
	getTypeChangedColumns,
	diffWrongTypeColumns,
} from '../../../../scripts/lib/expected-tables.mjs';

describe('extractTableNamesFromSource', () => {
	it('finds a single pgTable call with single-quoted name', () => {
		const src = `export const users = pgTable('users', { id: text() });`;
		expect(extractTableNamesFromSource(src)).toEqual(['users']);
	});

	it('finds multiple pgTable calls in one file', () => {
		const src = `
			export const a = pgTable('table_a', {});
			export const b = pgTable('table_b', {});
			export const c = pgTable("table_c", {});
		`;
		expect(extractTableNamesFromSource(src)).toEqual(['table_a', 'table_b', 'table_c']);
	});

	it('handles whitespace and newlines after pgTable(', () => {
		const src = `export const x = pgTable(\n\t'multiline_name',\n\t{}\n);`;
		expect(extractTableNamesFromSource(src)).toEqual(['multiline_name']);
	});

	it('returns empty array when no pgTable calls present', () => {
		const src = `export const NotATable = { foo: 'bar' };`;
		expect(extractTableNamesFromSource(src)).toEqual([]);
	});

	it('ignores commented-out pgTable calls only by virtue of being literal', () => {
		// Documents the regex behaviour: it does not parse comments, so a
		// commented-out pgTable call is still picked up. Schema files don't do
		// this in practice, but the test pins the behaviour so a future change
		// is intentional.
		const src = `// export const old = pgTable('legacy_table', {});`;
		expect(extractTableNamesFromSource(src)).toEqual(['legacy_table']);
	});

	it('rejects names with uppercase letters by not matching them', () => {
		const src = `export const x = pgTable('UsersTable', {});`;
		expect(extractTableNamesFromSource(src)).toEqual([]);
	});
});

describe('getExpectedTables (live schema)', () => {
	it('returns at least the canonical core tables', () => {
		const tables = getExpectedTables();
		// Spot-checks: every one of these would break the auth/sessions/docs flow
		// if missing. If a future refactor renames any of them, the assertion
		// fails loudly so the deploy migrations and tests are updated together.
		expect(tables).toContain('users');
		expect(tables).toContain('teams');
		expect(tables).toContain('sessions');
		expect(tables).toContain('documents');
		expect(tables).toContain('collections');
		expect(tables).toContain('webauthn_credentials');
	});

	it('returns a sorted unique list', () => {
		const tables = getExpectedTables();
		const sorted = [...tables].sort();
		expect(tables).toEqual(sorted);
		expect(new Set(tables).size).toBe(tables.length);
	});

	it('parses files with multiple pgTable declarations into separate entries', () => {
		// The schema today has e.g. api-keys.ts declaring 3 tables. The parser
		// must not stop at the first match.
		const tables = getExpectedTables();
		expect(tables).toContain('api_keys');
		expect(tables).toContain('api_key_collection_scopes');
		expect(tables).toContain('api_key_document_overrides');
	});
});

describe('getExpectedTables (synthetic schema dir)', () => {
	it('discovers tables from arbitrary .ts files in the directory', () => {
		const dir = mkdtempSync(join(tmpdir(), 'orimora-schema-'));
		try {
			writeFileSync(
				join(dir, 'foo.ts'),
				`export const foo = pgTable('foo_table', {});`,
				'utf-8'
			);
			writeFileSync(
				join(dir, 'bar.ts'),
				`export const bar = pgTable('bar_table', {});\nexport const bar2 = pgTable('bar_other', {});`,
				'utf-8'
			);
			writeFileSync(
				join(dir, 'index.ts'),
				`export * from './foo';`, // index.ts must be skipped (it re-exports, no pgTable)
				'utf-8'
			);
			const tables = getExpectedTables(dir);
			expect(tables).toEqual(['bar_other', 'bar_table', 'foo_table']);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('returns empty array on empty directory (no false positives)', () => {
		const dir = mkdtempSync(join(tmpdir(), 'orimora-empty-'));
		try {
			expect(getExpectedTables(dir)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('ignores non-.ts files', () => {
		const dir = mkdtempSync(join(tmpdir(), 'orimora-mixed-'));
		try {
			writeFileSync(
				join(dir, 'real.ts'),
				`export const x = pgTable('real_table', {});`,
				'utf-8'
			);
			writeFileSync(
				join(dir, 'noise.md'),
				`pgTable('not_a_real_table', ...) — just docs`,
				'utf-8'
			);
			writeFileSync(join(dir, 'noise.json'), `{ "pgTable": "json_table" }`, 'utf-8');
			expect(getExpectedTables(dir)).toEqual(['real_table']);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('does not recurse into subdirectories (flat schema convention)', () => {
		const dir = mkdtempSync(join(tmpdir(), 'orimora-nested-'));
		try {
			mkdirSync(join(dir, 'sub'));
			writeFileSync(
				join(dir, 'top.ts'),
				`export const t = pgTable('top_table', {});`,
				'utf-8'
			);
			writeFileSync(
				join(dir, 'sub', 'deep.ts'),
				`export const d = pgTable('deep_table', {});`,
				'utf-8'
			);
			expect(getExpectedTables(dir)).toEqual(['top_table']);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('diffMissingTables', () => {
	it('returns empty array when DB has every expected table', () => {
		expect(diffMissingTables(new Set(['a', 'b', 'c']), ['a', 'b', 'c'])).toEqual([]);
	});

	it('returns names missing from the DB in expected order', () => {
		expect(diffMissingTables(new Set(['a', 'c']), ['a', 'b', 'c', 'd'])).toEqual(['b', 'd']);
	});

	it('accepts iterables for both arguments', () => {
		expect(diffMissingTables(['a'], ['a', 'b'])).toEqual(['b']);
		expect(diffMissingTables(new Set(['a']), new Set(['a', 'b']))).toEqual(['b']);
	});

	it('returns empty array when expected is empty', () => {
		expect(diffMissingTables(new Set(['a']), [])).toEqual([]);
	});

	it('returns all expected when DB is empty', () => {
		expect(diffMissingTables(new Set(), ['a', 'b'])).toEqual(['a', 'b']);
	});

	it('treats DB extras as harmless (does not flag them)', () => {
		// We only care that everything the schema declares exists; the DB
		// having extra legacy tables is not a drift the runner blocks on.
		expect(diffMissingTables(new Set(['a', 'legacy_extra']), ['a'])).toEqual([]);
	});
});

describe('getCriticalColumns (F-12-014 column-level drift check)', () => {
	it('includes every column from historically non-idempotent migrations', () => {
		const cols = getCriticalColumns();
		const keys = new Set(cols.map((c) => `${c.table}.${c.column}`));
		// 0037
		expect(keys.has('team_llm_configs.max_tokens')).toBe(true);
		// 0038
		expect(keys.has('webhook_deliveries.request_headers')).toBe(true);
		expect(keys.has('webhook_deliveries.response_headers')).toBe(true);
		// 0039
		expect(keys.has('users.is_system_admin')).toBe(true);
		expect(keys.has('groups.is_system')).toBe(true);
	});

	it('returns objects with stable shape { table, column }', () => {
		for (const c of getCriticalColumns()) {
			expect(typeof c.table).toBe('string');
			expect(typeof c.column).toBe('string');
			expect(c.table.length).toBeGreaterThan(0);
			expect(c.column.length).toBeGreaterThan(0);
		}
	});
});

describe('diffMissingColumns', () => {
	it('returns empty array when every expected (table, column) is present', () => {
		expect(
			diffMissingColumns(new Set(['a.x', 'b.y']), [
				{ table: 'a', column: 'x' },
				{ table: 'b', column: 'y' },
			])
		).toEqual([]);
	});

	it('returns the pairs missing from the DB in input order', () => {
		expect(
			diffMissingColumns(new Set(['a.x']), [
				{ table: 'a', column: 'x' },
				{ table: 'a', column: 'y' },
				{ table: 'b', column: 'z' },
			])
		).toEqual([
			{ table: 'a', column: 'y' },
			{ table: 'b', column: 'z' },
		]);
	});

	it('accepts an iterable for the DB-side argument', () => {
		expect(
			diffMissingColumns(
				['a.x'],
				[
					{ table: 'a', column: 'x' },
					{ table: 'b', column: 'y' },
				]
			)
		).toEqual([{ table: 'b', column: 'y' }]);
	});

	it('treats DB extras as harmless', () => {
		expect(
			diffMissingColumns(new Set(['a.x', 'a.legacy', 'b.junk']), [
				{ table: 'a', column: 'x' },
			])
		).toEqual([]);
	});

	it('returns all expected when DB column set is empty', () => {
		expect(
			diffMissingColumns(new Set(), [
				{ table: 'a', column: 'x' },
				{ table: 'b', column: 'y' },
			])
		).toEqual([
			{ table: 'a', column: 'x' },
			{ table: 'b', column: 'y' },
		]);
	});
});

describe('diffWrongTypeColumns (A3-M-32 column-type drift)', () => {
	const expected = [
		{ table: 'webhooks', column: 'events', expectedType: 'jsonb' },
		{ table: 'notification_preferences', column: 'muted_types', expectedType: 'jsonb' },
	];

	it('flags a column whose actual type differs from expected', () => {
		const db = new Map([
			['webhooks.events', 'json'], // stamped-but-unapplied jsonb migration
			['notification_preferences.muted_types', 'jsonb'],
		]);
		expect(diffWrongTypeColumns(db, expected)).toEqual([
			{ table: 'webhooks', column: 'events', expectedType: 'jsonb', actualType: 'json' },
		]);
	});

	it('passes when every type matches', () => {
		const db = new Map([
			['webhooks.events', 'jsonb'],
			['notification_preferences.muted_types', 'jsonb'],
		]);
		expect(diffWrongTypeColumns(db, expected)).toEqual([]);
	});

	it('does NOT flag a MISSING column (that is the existence check’s job)', () => {
		const db = new Map([['webhooks.events', 'jsonb']]); // muted_types absent
		expect(diffWrongTypeColumns(db, expected)).toEqual([]);
	});

	it('accepts an iterable of entries, not just a Map', () => {
		expect(diffWrongTypeColumns([['webhooks.events', 'json']], expected)).toEqual([
			{ table: 'webhooks', column: 'events', expectedType: 'jsonb', actualType: 'json' },
		]);
	});

	it('curated type-changed set is non-empty and well-formed', () => {
		const cols = getTypeChangedColumns();
		expect(cols.length).toBeGreaterThan(0);
		for (const c of cols) {
			expect(typeof c.table).toBe('string');
			expect(typeof c.column).toBe('string');
			expect(typeof c.expectedType).toBe('string');
		}
	});
});
