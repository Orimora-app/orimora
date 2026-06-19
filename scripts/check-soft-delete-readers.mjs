#!/usr/bin/env node
/**
 * Soft-delete reader gate — audit Phase-1 §3 (findings C2/C3).
 *
 * Every read over the `documents` table must exclude trashed rows
 * (`isNull(documents.deletedAt)`), explicitly opt in (`includeDeleted`), or go
 * through `documentRepository` — otherwise soft-deleted content leaks (the P0-1
 * backlinks bug, the P0-3 collab-editor bug, …).
 *
 * This gate (file-level) flags any file under src/lib/server or src/routes that
 * reads `from(documents)` / `FROM documents` yet never mentions deletedAt /
 * includeDeleted / documentRepository, and is not allow-listed. The intent is to
 * stop a NEW unfiltered reader from being added; every existing occurrence was
 * triaged in audit/2026-06-19-umsetzungsplan.md §2.1.
 *
 * Phase 1: WARNING mode (exit 0) — surfaces drift without blocking. Set
 * BLOCKING=true (Phase 5) once migrated to fail CI on new violations.
 *
 * Allow-list: scripts/soft-delete-allowlist.json — { "files": { "<relpath>": "<reason>" } }.
 * Prefer adding the filter over an allow-list entry; each entry needs a reason.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['src/lib/server', 'src/routes'];
const BLOCKING = false; // Phase 5: flip to true to fail CI on new violations.

const READ_RE = /\bfrom\(\s*documents\s*\)|\bFROM\s+documents\b/;
// Accept both the Drizzle camelCase column and the raw-SQL snake_case form.
const OK_RE = /deletedAt|deleted_at|includeDeleted|documentRepository/;

function walk(dir, out) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const s = statSync(p);
		if (s.isDirectory()) walk(p, out);
		else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.spec.ts'))
			out.push(p);
	}
	return out;
}

function toPosix(p) {
	return p.split(sep).join('/');
}

const allowlist = JSON.parse(
	readFileSync(join(ROOT, 'scripts/soft-delete-allowlist.json'), 'utf8')
);
const allowed = new Set(Object.keys(allowlist.files ?? {}));

const files = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d), []));
const violations = [];
const skipped = [];

for (const abs of files) {
	const rel = toPosix(relative(ROOT, abs));
	const text = readFileSync(abs, 'utf8');
	if (!READ_RE.test(text)) continue;
	if (allowed.has(rel)) {
		skipped.push(rel);
		continue;
	}
	if (!OK_RE.test(text)) violations.push(rel);
}

// Detect stale allow-list entries so the list does not rot.
const staleAllow = [...allowed].filter((rel) => !skipped.includes(rel));

const label = BLOCKING ? 'ERROR' : 'WARN';
if (violations.length > 0) {
	console.error(
		`\n[${label}] soft-delete reader gate: ${violations.length} file(s) read documents without a deletedAt filter:`
	);
	for (const v of violations) {
		console.error(
			`  - ${v}  → add isNull(documents.deletedAt) / includeDeleted, or justify in scripts/soft-delete-allowlist.json`
		);
	}
} else {
	console.log(
		`[OK] soft-delete reader gate: no unfiltered document readers (${skipped.length} allow-listed).`
	);
}

if (staleAllow.length > 0) {
	console.error(
		`\n[${label}] stale allow-list entries (no longer read documents — remove them):`
	);
	for (const s of staleAllow) console.error(`  - ${s}`);
}

const failed = violations.length > 0 || staleAllow.length > 0;
process.exit(BLOCKING && failed ? 1 : 0);
