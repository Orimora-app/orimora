#!/usr/bin/env node
/**
 * File-size monolith gate — guards the "eine Datei = eine Verantwortlichkeit"
 * rule that prose alone failed to enforce (30 files > 800 lines, peak 2075).
 *
 * A CLAUDE.md rule cannot catch slow accretion: every single edit looks locally
 * justified and there is no cumulative stop-point. This gate makes the limit
 * deterministic.
 *
 * Two-part rule:
 *   1. THRESHOLD gate — any scanned file NOT in the baseline that exceeds
 *      THRESHOLD lines fails. New oversized files must be split (or, if truly
 *      justified, grandfathered into the baseline with a deliberate edit).
 *   2. Ratchet — files already over the limit are frozen in
 *      scripts/file-size-baseline.json at their current line count (the ceiling).
 *      They may only SHRINK: growing past the recorded ceiling fails. Once a file
 *      drops to THRESHOLD or below it has graduated and must be removed from the
 *      baseline (a stale entry fails too, so the list cannot rot).
 *
 * Line count uses `wc -l` semantics (number of newline characters) so the numbers
 * match the baseline and the shell survey that seeded it.
 *
 * Baseline: scripts/file-size-baseline.json — { "files": { "<relpath>": <maxLines> } }.
 * Regenerate / refresh ceilings after a refactor:  node scripts/check-file-size.mjs --write
 * Prefer splitting the file over adding a baseline entry.
 *
 * Flags: --quiet (suppress the [OK]/info output), --write (rewrite the baseline
 * from the current tree — used to seed it and to lower ceilings after wins).
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(REPO_ROOT, 'scripts/file-size-baseline.json');
const SCAN_DIRS = ['src'];
const THRESHOLD = 500;
// Generated or vendored code we do not own — never counts as a monolith.
const IGNORE_RE = /(^|\/)src\/lib\/paraglide\//;

/** @param {string} p */
function toPosix(p) {
	return p.split(sep).join('/');
}

/** wc -l semantics: count newline characters. @param {string} text */
function countLines(text) {
	const m = text.match(/\n/g);
	return m ? m.length : 0;
}

/**
 * @param {string} dir
 * @param {string[]} out
 * @returns {string[]}
 */
function walkSource(dir, out) {
	let entries;
	try {
		entries = readdirSync(dir);
	} catch {
		return out; // missing scan dir → nothing to check
	}
	for (const name of entries) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) {
			walkSource(p, out);
		} else if (
			(p.endsWith('.ts') || p.endsWith('.svelte')) &&
			!p.endsWith('.test.ts') &&
			!p.endsWith('.spec.ts') &&
			!p.endsWith('.d.ts')
		) {
			out.push(p);
		}
	}
	return out;
}

/**
 * Pure check (testable): scan `scanDirs` under `root` for files that exceed the
 * size budget, applying the baseline ratchet.
 *
 * @param {{ root: string, scanDirs?: string[], threshold?: number, baseline?: Record<string, number> }} opts
 * @returns {{
 *   sizes: Record<string, number>,
 *   overThreshold: { file: string, lines: number }[],
 *   grew: { file: string, lines: number, ceiling: number }[],
 *   graduated: string[],
 *   missing: string[]
 * }}
 */
export function scanFileSizes({
	root,
	scanDirs = SCAN_DIRS,
	threshold = THRESHOLD,
	baseline = {},
}) {
	const files = scanDirs.flatMap((d) => walkSource(join(root, d), []));
	/** @type {Record<string, number>} */
	const sizes = {};
	/** @type {{ file: string, lines: number }[]} */
	const overThreshold = [];
	/** @type {{ file: string, lines: number, ceiling: number }[]} */
	const grew = [];
	const seen = new Set();

	for (const abs of files) {
		const rel = toPosix(relative(root, abs));
		if (IGNORE_RE.test(rel)) continue;
		const lines = countLines(readFileSync(abs, 'utf8'));
		sizes[rel] = lines;

		if (rel in baseline) {
			seen.add(rel);
			const ceiling = baseline[rel];
			if (ceiling !== undefined && lines > ceiling) grew.push({ file: rel, lines, ceiling });
		} else if (lines > threshold) {
			overThreshold.push({ file: rel, lines });
		}
	}

	// Baseline entries that graduated (now ≤ threshold) or vanished → stale, remove them.
	const graduated = Object.keys(baseline).filter((rel) => {
		const s = sizes[rel];
		return s !== undefined && s <= threshold;
	});
	const missing = Object.keys(baseline).filter((rel) => !(rel in sizes));

	overThreshold.sort((a, b) => b.lines - a.lines);
	grew.sort((a, b) => b.lines - a.lines);
	return { sizes, overThreshold, grew, graduated, missing };
}

/**
 * Build a baseline map of every current file over THRESHOLD.
 * @param {string} root
 */
function buildBaseline(root) {
	const { sizes } = scanFileSizes({ root, baseline: {} });
	/** @type {Record<string, number>} */
	const files = {};
	for (const rel of Object.keys(sizes).sort()) {
		const s = sizes[rel];
		if (s !== undefined && s > THRESHOLD) files[rel] = s;
	}
	return { files };
}

function loadBaseline() {
	try {
		const json = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
		return json.files ?? {};
	} catch {
		return {};
	}
}

function main() {
	const quiet = process.argv.includes('--quiet');

	if (process.argv.includes('--write')) {
		const baseline = buildBaseline(REPO_ROOT);
		writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, '\t') + '\n');
		const n = Object.keys(baseline.files).length;
		console.log(`[OK] file-size baseline written: ${n} file(s) > ${THRESHOLD} lines frozen.`);
		process.exit(0);
	}

	const baseline = loadBaseline();
	const { overThreshold, grew, graduated, missing } = scanFileSizes({
		root: REPO_ROOT,
		baseline,
	});

	if (overThreshold.length > 0) {
		console.error(
			`\n[ERROR] file-size gate: ${overThreshold.length} new file(s) over ${THRESHOLD} lines (split them, or justify by adding to scripts/file-size-baseline.json):`
		);
		for (const { file, lines } of overThreshold) console.error(`  - ${file}  (${lines} lines)`);
	}

	if (grew.length > 0) {
		console.error(
			`\n[ERROR] file-size ratchet: ${grew.length} baselined file(s) grew past their frozen ceiling (they may only shrink):`
		);
		for (const { file, lines, ceiling } of grew)
			console.error(`  - ${file}  (${lines} lines, ceiling ${ceiling})`);
	}

	if (graduated.length > 0) {
		console.error(
			`\n[ERROR] file-size baseline: ${graduated.length} file(s) dropped to ≤${THRESHOLD} lines — remove them from scripts/file-size-baseline.json (run --write):`
		);
		for (const file of graduated) console.error(`  - ${file}`);
	}

	if (missing.length > 0) {
		console.error(
			`\n[ERROR] file-size baseline: ${missing.length} stale entry/entries for files that no longer exist — remove them (run --write):`
		);
		for (const file of missing) console.error(`  - ${file}`);
	}

	const failed =
		overThreshold.length > 0 || grew.length > 0 || graduated.length > 0 || missing.length > 0;

	if (!failed && !quiet) {
		const frozen = Object.keys(baseline).length;
		console.log(
			`[OK] file-size gate: no new monoliths; ${frozen} baselined file(s) holding or shrinking.`
		);
	}

	process.exit(failed ? 1 : 0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
