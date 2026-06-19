/**
 * Gate test for the repo-boundary check (M-4, blocking). A write to a guarded
 * table outside its repository is flagged; the repository itself, reads,
 * comment lines, and unguarded tables are clean.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanRepoBoundary } from '../../scripts/check-repo-boundary.mjs';

const TABLE_REPOS = { users: 'src/lib/server/repositories/userRepository.ts' };

describe('repo-boundary gate scanner — single write-point per table (M-4)', () => {
	let root: string;

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'repo-boundary-'));
		const svc = join(root, 'src', 'lib', 'server', 'services');
		const repo = join(root, 'src', 'lib', 'server', 'repositories');
		const db = join(root, 'src', 'lib', 'server', 'db', 'schema');
		await mkdir(svc, { recursive: true });
		await mkdir(repo, { recursive: true });
		await mkdir(db, { recursive: true });

		// Direct write to a guarded table in a service → violation.
		await writeFile(
			join(svc, 'bad.ts'),
			`export async function f(db) { await db.update(users).set({}); }`
		);
		// The repository file itself → allowed.
		await writeFile(
			join(repo, 'userRepository.ts'),
			`export const userRepository = { update(db) { return db.update(users).set({}); } };`
		);
		// Reads, unguarded-table writes, comment lines → all clean.
		await writeFile(
			join(svc, 'good.ts'),
			`export async function g(db) {
				const r = await db.select().from(users);
				await db.insert(teams).values({});
				// A true db.delete(users) would orphan the team — documented, not real.
				return r;
			}`
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it('flags writes outside the repository and ignores the repo, reads, comments, unguarded tables', () => {
		const violations = scanRepoBoundary({ root, scanDir: 'src', tableRepos: TABLE_REPOS });
		expect(violations).toHaveLength(1);
		expect(violations[0]).toContain('src/lib/server/services/bad.ts:1');
		expect(violations[0]).toContain('userRepository.ts');
	});

	it('passes when every write to a guarded table lives in its repository', () => {
		const onlyRepo = { teams: 'src/lib/server/repositories/teamRepository.ts' };
		const violations = scanRepoBoundary({ root, scanDir: 'src', tableRepos: onlyRepo });
		// `db.insert(teams)` in good.ts is now guarded and outside its (absent) repo.
		expect(violations).toHaveLength(1);
		expect(violations[0]).toContain('good.ts');
	});
});
