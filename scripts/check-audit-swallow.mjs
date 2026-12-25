#!/usr/bin/env node
/**
 * Audit gate: no audit write is swallowed on its own (S0-7,
 * audit/2026-12-24-pflegezyklus-kaizen-design.md).
 *
 * An audit row that cannot be written leaves a hole in the trail. Where the
 * action must go on regardless, the write goes through `auditBestEffort`
 * (`services/audit.ts`), which counts the failure as a metric and for the hint
 * on the admin audit page. This flags a `logAuditEvent(...)` call that
 *   - is followed by `.catch(`,
 *   - is not awaited or returned (fire-and-forget), or
 *   - is the first statement of a `try` block (its own try/catch).
 * A `logAuditEvent` that is awaited and may fail the surrounding operation
 * (inside a transaction, or where the audit row is mandatory) is fine.
 *
 * BLOCKING: the code base is clean, a new swallowed write fails CI (exit 1).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIR = 'src';
/** The helper itself wraps the call in a try. */
const ALLOWED = new Set(['src/lib/server/services/audit.ts']);

const CALL = 'logAuditEvent(';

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
 * Index right after the parenthesis that closes the call opened before `from`.
 *
 * @param {string} source
 * @param {number} from
 * @returns {number}
 */
function endOfCall(source, from) {
	let depth = 1;
	let i = from;
	while (depth > 0 && i < source.length) {
		if (source[i] === '(') depth++;
		else if (source[i] === ')') depth--;
		i++;
	}
	return i;
}

/**
 * Why the call at `start` swallows its failure, or `null` if it does not.
 *
 * @param {string} source
 * @param {number} start
 * @returns {string | null}
 */
function swallowReason(source, start) {
	const before = source.slice(0, start);
	const after = source.slice(endOfCall(source, start + CALL.length));
	if (/^\s*\.catch\(/.test(after)) return 'followed by .catch()';
	if (/try\s*\{\s*(?:await\s+)?$/.test(before)) return 'wrapped in its own try/catch';
	if (/\bfunction\s+$/.test(before) || /\bimport\b[^;]*$/.test(before)) return null;
	if (!/(?:await|return|=>)\s+$/.test(before)) return 'not awaited';
	return null;
}

/**
 * Pure check (testable): `file:line (reason)` for every swallowed audit write
 * under `scanDir` within `root`.
 *
 * @param {{ root: string, scanDir?: string }} opts
 * @returns {string[]}
 */
export function scanSwallowedAuditWrites({ root, scanDir = SCAN_DIR }) {
	/** @type {string[]} */
	const violations = [];
	for (const abs of walkTs(join(root, scanDir), [])) {
		const rel = toPosix(relative(root, abs));
		if (ALLOWED.has(rel)) continue;
		const source = readFileSync(abs, 'utf8');
		let at = source.indexOf(CALL);
		while (at !== -1) {
			const isWholeName = at === 0 || !/[\w$.]/.test(source.charAt(at - 1));
			const reason = isWholeName ? swallowReason(source, at) : null;
			if (reason) {
				const line = source.slice(0, at).split('\n').length;
				violations.push(`${rel}:${line} (${reason})`);
			}
			at = source.indexOf(CALL, at + CALL.length);
		}
	}
	return violations;
}

function main() {
	const violations = scanSwallowedAuditWrites({ root: REPO_ROOT });
	if (violations.length > 0) {
		console.error(`\n[ERROR] audit gate: ${violations.length} swallowed audit write(s):`);
		for (const v of violations) {
			console.error(`  - ${v}  → use auditBestEffort(), which counts the failure`);
		}
		process.exit(1);
	}
	console.log('[OK] audit gate: no audit write is swallowed outside auditBestEffort.');
	process.exit(0);
}

// Run as a CLI only when invoked directly — importing for tests must not exit.
if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
