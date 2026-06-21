#!/usr/bin/env node
/**
 * Soft-delete reader gate — audit Phase-1 §3 (findings C2/C3), blocking since Phase 5.
 * Extended to `collections` (archaudit 2026-06-21 §1: 11 unfiltered collection reads).
 *
 * Every read over the `documents` OR `collections` table must exclude trashed
 * rows (`isNull(<table>.deletedAt)` / raw `deleted_at`), explicitly opt in
 * (`includeDeleted`), or go through a repository — otherwise soft-deleted
 * content leaks (the P0-1 backlinks bug, the P0-3 collab-editor bug, the
 * trashed-collection-in-export bug SDL-17, …).
 *
 * This gate (file-level) flags any file under src/lib/server or src/routes that
 * reads `from(documents)` / `from(collections)` yet never mentions deletedAt /
 * deleted_at / includeDeleted / documentRepository, and is not allow-listed. The
 * intent is to stop a NEW unfiltered reader from being added; every existing
 * occurrence was triaged in audit/2026-06-19-umsetzungsplan.md §2.1 and
 * audit/2026-06-21-archaudit-findings.md §1.
 *
 * BLOCKING (Phase 5): the soft-delete reader path is fully migrated (0 violations),
 * so a new violation FAILS CI (exit 1). Stale allow-list entries also fail so the
 * list cannot rot.
 *
 * Allow-list: scripts/soft-delete-allowlist.json — { "files": { "<relpath>": "<reason>" } }.
 * Prefer adding the filter over an allow-list entry; each entry needs a reason.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['src/lib/server', 'src/routes'];

const READ_RE = /\bfrom\(\s*(?:documents|collections)\s*\)|\bFROM\s+(?:documents|collections)\b/;
// Accept the Drizzle camelCase column, the raw-SQL snake_case form, the explicit
// opt-in, or going through the repository. Matches both documents.deletedAt and
// collections.deletedAt.
const OK_RE = /deletedAt|deleted_at|includeDeleted|documentRepository/;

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
		return out; // missing scan dir → nothing to check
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
 * Pure check (testable): scan `scanDirs` under `root` for document readers that
 * neither filter soft-deletes nor are allow-listed.
 *
 * @param {{ root: string, scanDirs?: string[], allowed?: Set<string> }} opts
 * @returns {{ violations: string[], skipped: string[], staleAllow: string[] }}
 */
export function scanSoftDeleteReaders({ root, scanDirs = SCAN_DIRS, allowed = new Set() }) {
	const files = scanDirs.flatMap((d) => walkTs(join(root, d), []));
	/** @type {string[]} */
	const violations = [];
	/** @type {string[]} */
	const skipped = [];

	for (const abs of files) {
		const rel = toPosix(relative(root, abs));
		const text = readFileSync(abs, 'utf8');
		if (!READ_RE.test(text)) continue;
		if (allowed.has(rel)) {
			skipped.push(rel);
			continue;
		}
		if (!OK_RE.test(text)) violations.push(rel);
	}

	// Allow-list entries that no longer read documents → stale, must be removed.
	const staleAllow = [...allowed].filter((rel) => !skipped.includes(rel));
	return { violations, skipped, staleAllow };
}

function main() {
	const allowlist = JSON.parse(
		readFileSync(join(REPO_ROOT, 'scripts/soft-delete-allowlist.json'), 'utf8')
	);
	const allowed = new Set(Object.keys(allowlist.files ?? {}));
	const { violations, skipped, staleAllow } = scanSoftDeleteReaders({ root: REPO_ROOT, allowed });

	if (violations.length > 0) {
		console.error(
			`\n[ERROR] soft-delete reader gate: ${violations.length} file(s) read documents/collections without a deletedAt filter:`
		);
		for (const v of violations) {
			console.error(
				`  - ${v}  → add isNull(<table>.deletedAt) / includeDeleted, or justify in scripts/soft-delete-allowlist.json`
			);
		}
	} else {
		console.log(
			`[OK] soft-delete reader gate: no unfiltered document/collection readers (${skipped.length} allow-listed).`
		);
	}

	if (staleAllow.length > 0) {
		console.error(
			`\n[ERROR] stale allow-list entries (no longer read documents/collections — remove them):`
		);
		for (const s of staleAllow) console.error(`  - ${s}`);
	}

	process.exit(violations.length > 0 || staleAllow.length > 0 ? 1 : 0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
