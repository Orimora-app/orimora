#!/usr/bin/env node
/**
 * Published-only reader gate (L-AUDIT-2). Folder-share tokens (`kb_` with
 * `publishedOnly`) must only ever see PUBLISHED document content. That invariant
 * is enforced dispersed across the v1 read handlers (documents list/[id],
 * collections.export) rather than at one choke point — which is exactly how the
 * draft-leak M-1 (collections.export) slipped in. This gate stops the next one.
 *
 * It flags any file under src/routes/api/v1 that BOTH returns document content
 * (selects `documents.content`, serializes Markdown, or zips a collection) AND
 * handles API-key callers (`apiKey`), yet never mentions `publishedOnly` — i.e. a
 * content-returning v1 read surface that forgot the folder-share filter. Fix by
 * applying the filter (see `publishedOnlyConditions` / the `publishStatus`
 * pattern), or justify in scripts/published-only-allowlist.json.
 *
 * BLOCKING: 0 violations today, so a new one FAILS CI. Stale allow-list entries
 * also fail so the list cannot rot.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['src/routes/api/v1'];

// Returns document body content to the caller: a raw content select, Markdown
// serialization, the list's markdown field, or a collection zip export.
const CONTENT_RE =
	/documents\.content|tiptapJsonToMarkdown|markdownText|buildCollection(?:Markdown|Html)Zip/;
// Handles API-key callers (folder-share tokens arrive as `apiKey` on locals).
const APIKEY_RE = /apiKey/;
// Consults the published-only invariant in some form.
const OK_RE = /publishedOnly/;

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
 * Pure check (testable): scan `scanDirs` under `root` for content-returning,
 * API-key-reachable v1 readers that never mention the published-only filter.
 *
 * @param {{ root: string, scanDirs?: string[], allowed?: Set<string> }} opts
 * @returns {{ violations: string[], skipped: string[], staleAllow: string[] }}
 */
export function scanPublishedOnlyReaders({ root, scanDirs = SCAN_DIRS, allowed = new Set() }) {
	const files = scanDirs.flatMap((d) => walkTs(join(root, d), []));
	/** @type {string[]} */
	const violations = [];
	/** @type {string[]} */
	const skipped = [];

	for (const abs of files) {
		const rel = toPosix(relative(root, abs));
		const text = readFileSync(abs, 'utf8');
		// Only content-returning, API-key-reachable readers are in scope.
		if (!CONTENT_RE.test(text) || !APIKEY_RE.test(text)) continue;
		if (allowed.has(rel)) {
			skipped.push(rel);
			continue;
		}
		if (!OK_RE.test(text)) violations.push(rel);
	}

	const staleAllow = [...allowed].filter((rel) => !skipped.includes(rel));
	return { violations, skipped, staleAllow };
}

function main() {
	const allowlist = JSON.parse(
		readFileSync(join(REPO_ROOT, 'scripts/published-only-allowlist.json'), 'utf8')
	);
	const allowed = new Set(Object.keys(allowlist.files ?? {}));
	const { violations, skipped, staleAllow } = scanPublishedOnlyReaders({
		root: REPO_ROOT,
		allowed,
	});

	if (violations.length > 0) {
		console.error(
			`\n[ERROR] published-only gate: ${violations.length} content-returning v1 reader(s) handle API keys without the publishedOnly filter:`
		);
		for (const v of violations) {
			console.error(
				`  - ${v}  → apply the publishedOnly filter (drafts must not leak to folder-share tokens), or justify in scripts/published-only-allowlist.json`
			);
		}
	} else {
		console.log(
			`[OK] published-only gate: no content-returning v1 reader misses the publishedOnly filter (${skipped.length} allow-listed).`
		);
	}

	if (staleAllow.length > 0) {
		console.error(`\n[ERROR] stale allow-list entries (no longer match — remove them):`);
		for (const s of staleAllow) console.error(`  - ${s}`);
	}

	process.exit(violations.length > 0 || staleAllow.length > 0 ? 1 : 0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
