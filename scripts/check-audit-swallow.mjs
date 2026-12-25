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
 *   - sits in a `try` block whose `catch` does not throw (the failure ends
 *     there, at best as a log line).
 * A `logAuditEvent` that is awaited and may fail the surrounding operation
 * (inside a transaction, or where the audit row is mandatory) is fine.
 *
 * Text-based, no parser: braces in strings or comments between a `try` and the
 * call can mislead it. Good enough for the shapes this code base uses.
 *
 * BLOCKING: the code base is clean, a new swallowed write fails CI (exit 1).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIR = 'src';
/**
 * Files the try rule does not apply to. Their `catch` turns the failure into an
 * error response instead of throwing: the audit write is mandatory there, and
 * without it the request fails. The other rules still apply to them.
 */
const CATCH_FAILS_THE_REQUEST = new Set([
	// The helper itself: its catch is the one place that counts the failure.
	'src/lib/server/services/audit.ts',
	// No audit row, no backup download.
	'src/routes/api/admin/backup.download/+server.ts',
	'src/routes/api/admin/backup.setOffsite/+server.ts',
	'src/routes/api/admin/backup.setupEncryption/+server.ts',
	// No audit row, no token: the grant answers with an OAuth error.
	'src/routes/oauth/token/+server.ts',
]);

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
 * Index right after the brace that closes the block opened at `open`.
 *
 * @param {string} source
 * @param {number} open index of the opening brace
 * @returns {number}
 */
function endOfBlock(source, open) {
	let depth = 1;
	let i = open + 1;
	while (depth > 0 && i < source.length) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}') depth--;
		i++;
	}
	return i;
}

/**
 * Whether the code at `at` sits in a `try` block whose `catch` never throws.
 * Walks outwards through every enclosing block.
 *
 * @param {string} source
 * @param {number} at
 * @returns {boolean}
 */
function inTryThatSwallows(source, at) {
	let depth = 0;
	for (let i = at - 1; i >= 0; i--) {
		const ch = source[i];
		if (ch === '}') depth++;
		else if (ch === '{') {
			if (depth > 0) {
				depth--;
				continue;
			}
			if (!/\btry\s*$/.test(source.slice(0, i))) continue;
			const afterTry = endOfBlock(source, i);
			const handler = /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(source.slice(afterTry));
			// `try … finally` without a catch lets the failure through.
			if (!handler) continue;
			const open = afterTry + handler[0].length - 1;
			const body = source.slice(open, endOfBlock(source, open));
			if (!/\bthrow\b/.test(body)) return true;
		}
	}
	return false;
}

/**
 * Why the call at `start` swallows its failure, or `null` if it does not.
 *
 * @param {string} source
 * @param {number} start
 * @param {boolean} checkTry
 * @returns {string | null}
 */
function swallowReason(source, start, checkTry) {
	const before = source.slice(0, start);
	const after = source.slice(endOfCall(source, start + CALL.length));
	if (/\bfunction\s+$/.test(before) || /\bimport\b[^;]*$/.test(before)) return null;
	if (/^\s*\.catch\(/.test(after)) return 'followed by .catch()';
	if (!/(?:await|return|=>)\s+$/.test(before)) return 'not awaited';
	if (checkTry && inTryThatSwallows(source, start)) return 'in a try whose catch does not throw';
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
		const checkTry = !CATCH_FAILS_THE_REQUEST.has(rel);
		const source = readFileSync(abs, 'utf8');
		let at = source.indexOf(CALL);
		while (at !== -1) {
			const isWholeName = at === 0 || !/[\w$.]/.test(source.charAt(at - 1));
			const reason = isWholeName ? swallowReason(source, at, checkTry) : null;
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
