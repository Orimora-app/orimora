#!/usr/bin/env node
/**
 * Dependency audit gate. `yarn audit` (yarn 1) has no way to record a triaged
 * advisory, so a single finding without an applicable fix keeps the gate red
 * and trains everyone to ignore it. This wrapper runs the audit, drops the
 * advisories listed in scripts/audit-exceptions.json and fails on the rest.
 *
 * BLOCKING on any moderate+ advisory that is not excepted. An exception that
 * has passed its `expires` date, or that no longer matches a reported
 * advisory, fails too: the first forces a re-triage, the second removes dead
 * entries once the fix has landed.
 *
 * Usage: node scripts/check-audit.mjs [--today=YYYY-MM-DD]
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXCEPTIONS_FILE = join(ROOT, 'scripts', 'audit-exceptions.json');
const BLOCKING = new Set(['moderate', 'high', 'critical']);
const MAX_BUFFER_BYTES = 256 * 1024 * 1024;

/** @typedef {{id: string, module: string, severity: string, title: string, paths: Set<string>}} Advisory */

/**
 * Parses the JSON-lines output of `yarn audit --json` into one record per
 * advisory (yarn repeats an advisory once per dependency path).
 * @param {string} stdout
 * @returns {Map<string, Advisory>}
 */
export function parseAuditOutput(stdout) {
	const advisories = new Map();
	for (const line of stdout.split('\n')) {
		if (!line.trim()) continue;
		let entry;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (entry.type !== 'auditAdvisory') continue;
		const advisory = entry.data.advisory;
		const id = advisory.github_advisory_id ?? String(advisory.id);
		const known = advisories.get(id) ?? {
			id,
			module: advisory.module_name,
			severity: advisory.severity,
			title: advisory.title,
			paths: new Set(),
		};
		known.paths.add(entry.data.resolution.path);
		advisories.set(id, known);
	}
	return advisories;
}

/**
 * Splits the reported advisories into blocking findings and problems with the
 * exception list itself.
 * @param {Map<string, Advisory>} advisories
 * @param {Record<string, {module: string, reason: string, expires: string}>} exceptions
 * @param {string} today ISO date (YYYY-MM-DD)
 */
export function evaluate(advisories, exceptions, today) {
	/** @type {Advisory[]} */
	const findings = [];
	/** @type {Advisory[]} */
	const expired = [];
	/** @type {string[]} */
	const invalid = [];
	const used = new Set();

	for (const [id, exception] of Object.entries(exceptions)) {
		if (!exception.reason || !/^\d{4}-\d{2}-\d{2}$/.test(exception.expires ?? '')) {
			invalid.push(id);
		}
	}

	for (const advisory of advisories.values()) {
		if (!BLOCKING.has(advisory.severity)) continue;
		const exception = exceptions[advisory.id];
		if (!exception || invalid.includes(advisory.id)) {
			findings.push(advisory);
			continue;
		}
		used.add(advisory.id);
		if (exception.expires < today) expired.push(advisory);
	}

	const unused = Object.keys(exceptions).filter((id) => !used.has(id) && !invalid.includes(id));
	return { findings, expired, invalid, unused, excepted: used.size };
}

function main() {
	const todayArg = process.argv.find((arg) => arg.startsWith('--today='));
	const today = todayArg
		? todayArg.slice('--today='.length)
		: new Date().toISOString().slice(0, 10);

	const { exceptions } = JSON.parse(readFileSync(EXCEPTIONS_FILE, 'utf8'));
	const audit = spawnSync('yarn', ['audit', '--level', 'moderate', '--json'], {
		cwd: ROOT,
		encoding: 'utf8',
		maxBuffer: MAX_BUFFER_BYTES,
	});
	if (audit.error) {
		console.error(`✖ could not run yarn audit: ${audit.error.message}`);
		process.exit(2);
	}
	// yarn audit exits non-zero on findings; only an empty stdout means it did not run.
	if (!audit.stdout.includes('"auditSummary"')) {
		console.error('✖ yarn audit produced no summary (registry unreachable?)');
		console.error(audit.stderr.trim());
		process.exit(2);
	}

	const result = evaluate(parseAuditOutput(audit.stdout), exceptions, today);
	const describe = (/** @type {Advisory} */ a) =>
		`    ${a.severity.padEnd(8)} ${a.module} — ${a.title} (${a.id})\n             via ${[...a.paths].slice(0, 3).join(', ')}`;

	if (result.findings.length > 0) {
		console.error(`✖ ${result.findings.length} advisory(ies) without an exception:`);
		for (const advisory of result.findings) console.error(describe(advisory));
	}
	if (result.expired.length > 0) {
		console.error(`✖ ${result.expired.length} exception(s) past their expiry — re-triage:`);
		for (const advisory of result.expired) console.error(describe(advisory));
	}
	if (result.invalid.length > 0) {
		console.error(
			`✖ exception(s) without reason or valid expires: ${result.invalid.join(', ')}`
		);
	}
	if (result.unused.length > 0) {
		console.error(
			`✖ exception(s) no longer reported — remove them: ${result.unused.join(', ')}`
		);
	}

	const failed =
		result.findings.length +
		result.expired.length +
		result.invalid.length +
		result.unused.length;
	if (failed > 0) {
		console.error('Audit gate FAILED. Upgrade, or triage in scripts/audit-exceptions.json.');
		process.exit(1);
	}
	console.log(
		`[OK] audit gate: no untriaged moderate+ advisories (${result.excepted} excepted).`
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
