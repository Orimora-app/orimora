#!/usr/bin/env node
/**
 * Repository-boundary gate (M-4) — a table has exactly ONE write-point.
 *
 * The reviewer's core concern: "an verschiedensten Stellen wird direkt in der
 * Datenbank insertet/geupdatet" — so a schema or write-semantics change ripples
 * through the whole app. The fix is a repository per table/domain. This gate
 * enforces it mechanically: for every guarded table, `db.insert/update/delete(table)`
 * (and the `tx.` / `locals.db.` variants) may appear ONLY in that table's repository
 * file. Anywhere else is a violation (exit 1).
 *
 * Adding a table to {@link TABLE_REPOS} extends the gate — that is the single
 * registration point as more repositories land (teamRepository, …).
 *
 * NOT matched (intentionally):
 *   - reads (`db.select(...).from(table)`) — writes are the side-effect risk
 *   - comment lines (`//`, `*`, `/*`) — e.g. the `db.delete(users)` doc anchor
 *     in the schema definition
 *   - test files (`*.test.ts` / `*.spec.ts`) — fixtures seed rows directly
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIR = 'src';

/**
 * Guarded table → its sole repository file (POSIX-relative to the repo root).
 * Each `db.(insert|update|delete)(<table>)` is allowed only in this file.
 */
export const TABLE_REPOS = {
	users: 'src/lib/server/repositories/userRepository.ts',
	teams: 'src/lib/server/repositories/teamRepository.ts',
	notifications: 'src/lib/server/repositories/notificationRepository.ts',
	apiKeys: 'src/lib/server/repositories/apiKeyRepository.ts',
	apiKeyOwnershipTransfers: 'src/lib/server/repositories/apiKeyOwnershipTransferRepository.ts',
	userIdentities: 'src/lib/server/repositories/userIdentityRepository.ts',
};

const WRITE_RE =
	/(?:locals\.db|event\.locals\.db|\bdb|\btx|\btrx)\s*\.\s*(?:insert|update|delete)\s*\(\s*(\w+)\s*\)/;

/** @param {string} p */
function toPosix(p) {
	return p.split(sep).join('/');
}

/** @param {string} line */
function isCommentLine(line) {
	const t = line.trimStart();
	return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/**
 * @param {string} dir
 * @param {string[]} out
 * @returns {string[]}
 */
function walkTs(dir, out) {
	let entries;
	try {
		entries = readdirSync(dir);
	} catch {
		return out;
	}
	for (const name of entries) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walkTs(p, out);
		else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.spec.ts'))
			out.push(p);
	}
	return out;
}

/**
 * Pure check (testable): returns one `file:line → reason` string for every
 * write to a guarded table that lives outside that table's repository file.
 *
 * @param {{ root: string, scanDir?: string, tableRepos?: Record<string, string> }} opts
 * @returns {string[]}
 */
export function scanRepoBoundary({ root, scanDir = SCAN_DIR, tableRepos = TABLE_REPOS }) {
	const files = walkTs(join(root, scanDir), []);
	/** @type {string[]} */
	const violations = [];
	for (const abs of files) {
		const rel = toPosix(relative(root, abs));
		const lines = readFileSync(abs, 'utf8').split('\n');
		lines.forEach((line, i) => {
			if (isCommentLine(line)) return;
			const m = WRITE_RE.exec(line);
			if (!m || !m[1]) return;
			const table = m[1];
			const owner = tableRepos[table];
			if (!owner) return; // table not guarded
			if (rel === owner) return; // the write-point itself
			violations.push(`${rel}:${i + 1}  → write to \`${table}\` must go through ${owner}`);
		});
	}
	return violations;
}

function main() {
	const violations = scanRepoBoundary({ root: REPO_ROOT });
	if (violations.length > 0) {
		console.error(
			`\n[ERROR] repo-boundary gate: ${violations.length} direct write(s) to a guarded table outside its repository:`
		);
		for (const v of violations) console.error(`  - ${v}`);
		process.exit(1);
	}
	const tables = Object.keys(TABLE_REPOS).join(', ');
	console.log(`[OK] repo-boundary gate: all writes to {${tables}} go through their repository.`);
	process.exit(0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
