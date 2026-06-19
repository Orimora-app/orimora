#!/usr/bin/env node
/**
 * Layering gate — transport layer stays DB-free (routes/CLAUDE.md, audit §6).
 *
 * Route handlers (`src/routes/**`) must not write the database directly; the
 * read-merge-write logic belongs in a service so a schema change has a single
 * home and a partial change cannot leak side-effects into the transport layer.
 * This flags `db.insert/update/delete(...)` (and `locals.db.` / `tx.` variants)
 * anywhere under `src/routes`. Service CALLS (`updateTeam(locals.db, …)`) and
 * `cookies.delete(...)` / `formData.delete(...)` are not matched.
 *
 * BLOCKING (Phase 5): the routes are clean (0 writes after the SoC refactor), so
 * a newly introduced direct write fails CI (exit 1). Reads are intentionally NOT
 * gated yet — writes are the side-effect risk the reviewer flagged.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIR = 'src/routes';

const WRITE_RE =
	/(?:locals\.db|event\.locals\.db|\bdb|\btx|\btrx)\s*\.\s*(?:insert|update|delete)\s*\(/;

/** @param {string} p */
function toPosix(p) {
	return p.split(sep).join('/');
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
 * Pure check (testable): returns `file:line` for every direct DB write found
 * under `scanDir` within `root`.
 *
 * @param {{ root: string, scanDir?: string }} opts
 * @returns {string[]}
 */
export function scanRouteDbWrites({ root, scanDir = SCAN_DIR }) {
	const files = walkTs(join(root, scanDir), []);
	/** @type {string[]} */
	const violations = [];
	for (const abs of files) {
		const rel = toPosix(relative(root, abs));
		const lines = readFileSync(abs, 'utf8').split('\n');
		lines.forEach((line, i) => {
			if (WRITE_RE.test(line)) violations.push(`${rel}:${i + 1}`);
		});
	}
	return violations;
}

function main() {
	const violations = scanRouteDbWrites({ root: REPO_ROOT });
	if (violations.length > 0) {
		console.error(
			`\n[ERROR] layering gate: ${violations.length} direct DB write(s) in the route/transport layer:`
		);
		for (const v of violations) {
			console.error(`  - ${v}  → move the write into a service and call it from the handler`);
		}
		process.exit(1);
	}
	console.log(
		'[OK] layering gate: no direct DB writes in src/routes (transport layer is clean).'
	);
	process.exit(0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
