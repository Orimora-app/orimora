#!/usr/bin/env node
/**
 * Staged-secret gate (pre-commit). Stops credentials from being committed
 * instead of trusting the "secrets only in .env" rule. Zero dependencies
 * (gitleaks/git-secrets are not installed and would break commits for anyone
 * lacking the binary) — high-signal regexes, tuned for near-zero false positives.
 *
 * Scans only files staged for commit (git diff --cached). Placeholder/example
 * files and lockfiles are skipped. Run manually over a path with --all <glob>
 * is intentionally NOT supported; this is a commit-time guard.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';

// Files that legitimately contain placeholders or vendored hashes.
const SKIP_FILE =
	/(^|\/)(\.env\.example|yarn\.lock|package-lock\.json|pnpm-lock\.yaml)$|\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|pdf|lock|min\.(js|css))$/;

/** @type {{ name: string, re: RegExp }[]} */
const RULES = [
	{
		name: 'Private key block',
		re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
	},
	{ name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
	{ name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
	{ name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
	{ name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
	{ name: 'Stripe secret key', re: /\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/ },
	// Generic: a secret-named identifier assigned a long literal. Ignores env
	// references and obvious placeholders to keep false positives near zero.
	// `dev-`/`test-` prefixes are placeholders by convention in this repo
	// (config.ts's DEV_* fallbacks, which requireInProd refuses in production).
	// Without them the gate blocked every commit that merely touched config.ts,
	// since it scans whole staged files rather than just the diff.
	{
		name: 'Hardcoded secret assignment',
		re: /(secret|token|passwd|password|api[_-]?key|private[_-]?key|access[_-]?key)\s*[:=]\s*['"`](?!process\.env|import\.meta|your[_-]|changeme|xxx|placeholder|example|dev[_-]|test[_-]|\$\{)[A-Za-z0-9/+=_-]{20,}['"`]/i,
	},
];

/**
 * Pure scan (testable): return findings for a single file's text.
 * @param {string} text
 * @returns {{ rule: string, line: number, snippet: string }[]}
 */
export function scanText(text) {
	/** @type {{ rule: string, line: number, snippet: string }[]} */
	const hits = [];
	const lines = text.split('\n');
	lines.forEach((line, i) => {
		for (const { name, re } of RULES) {
			if (re.test(line))
				hits.push({ rule: name, line: i + 1, snippet: line.trim().slice(0, 80) });
		}
	});
	return hits;
}

function stagedFiles() {
	const out = execFileSync(
		'git',
		['diff', '--cached', '--name-only', '--diff-filter=ACM', '-z'],
		{
			encoding: 'utf8',
		}
	);
	return out.split('\0').filter(Boolean);
}

function main() {
	let files;
	try {
		files = stagedFiles();
	} catch {
		process.exit(0); // not a git context / nothing staged → nothing to do
	}

	/** @type {{ file: string, rule: string, line: number, snippet: string }[]} */
	const findings = [];
	for (const file of files) {
		if (SKIP_FILE.test(file) || !existsSync(file)) continue;
		try {
			if (statSync(file).size > 2_000_000) continue; // skip large/binary blobs
			for (const h of scanText(readFileSync(file, 'utf8'))) findings.push({ file, ...h });
		} catch {
			continue; // unreadable/binary → skip
		}
	}

	if (findings.length === 0) process.exit(0);

	console.error(`\n[ERROR] secret gate: ${findings.length} possible secret(s) in staged files:`);
	for (const f of findings) console.error(`  - ${f.file}:${f.line}  [${f.rule}]  ${f.snippet}`);
	console.error(`\n  Move it to .env (gitignored) and reference via config. If this is a false`);
	console.error(`  positive, unstage the line or adjust scripts/check-secrets.mjs.`);
	process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
