/**
 * Gate test for the soft-delete reader check (Phase 5: blocking). Verifies the
 * pure scanner so the gate itself cannot silently rot: a new unfiltered reader
 * is flagged, filtered/allow-listed ones are not, and stale allow-list entries
 * surface.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanSoftDeleteReaders } from '../../scripts/check-soft-delete-readers.mjs';

describe('soft-delete reader gate scanner (§3, Phase 5)', () => {
	let root: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'sd-gate-'));
		const dir = join(root, 'src');
		await mkdir(dir, { recursive: true });

		// Unfiltered reader → violation.
		await writeFile(
			join(dir, 'bad.ts'),
			`export const q = (db) => db.select().from(documents).where(eq(documents.teamId, t));`
		);
		// Drizzle camelCase filter → OK.
		await writeFile(
			join(dir, 'good-camel.ts'),
			`export const q = (db) => db.select().from(documents).where(isNull(documents.deletedAt));`
		);
		// Raw-SQL snake_case filter → OK.
		await writeFile(
			join(dir, 'good-raw.ts'),
			'export const q = sql`SELECT 1 FROM documents WHERE deleted_at IS NULL`;'
		);
		// Reads documents but no filter — only OK because allow-listed.
		await writeFile(
			join(dir, 'allowed.ts'),
			`export const q = (db) => db.select().from(documents).where(eq(documents.id, id));`
		);
		// Does not read documents → ignored.
		await writeFile(join(dir, 'unrelated.ts'), `export const x = 1;`);
		// Test files are skipped.
		await writeFile(
			join(dir, 'bad.test.ts'),
			`export const q = (db) => db.select().from(documents);`
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('flags an unfiltered reader and passes filtered/allow-listed ones', () => {
		const { violations, skipped } = scanSoftDeleteReaders({
			root,
			scanDirs: ['src'],
			allowed: new Set(['src/allowed.ts']),
		});

		expect(violations).toEqual(['src/bad.ts']);
		expect(skipped).toEqual(['src/allowed.ts']);
	});

	it('does not flag camelCase, raw-SQL, or test-file readers', () => {
		const { violations } = scanSoftDeleteReaders({
			root,
			scanDirs: ['src'],
			allowed: new Set(['src/allowed.ts']),
		});
		expect(violations).not.toContain('src/good-camel.ts');
		expect(violations).not.toContain('src/good-raw.ts');
		expect(violations).not.toContain('src/bad.test.ts');
	});

	it('reports a stale allow-list entry that no longer reads documents', () => {
		const { staleAllow } = scanSoftDeleteReaders({
			root,
			scanDirs: ['src'],
			allowed: new Set(['src/allowed.ts', 'src/unrelated.ts']),
		});
		expect(staleAllow).toEqual(['src/unrelated.ts']);
	});
});
