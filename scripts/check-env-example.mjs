#!/usr/bin/env node
/**
 * .env.example drift check (F-11-005).
 *
 * Runs in CI (via `yarn lint`) to catch silent drift between the typed
 * server config (`src/lib/server/config.ts` — the single source of
 * truth for which env vars the app reads) and `.env.example` (the
 * onboarding contract for new developers / new deployments).
 *
 * Failure mode this guards against:
 *
 *   - dev adds `env.NEW_FANCY_FLAG ?? 'default'` to config.ts
 *   - never updates .env.example
 *   - on a fresh deploy the operator has no idea the flag exists,
 *     defaults silently apply, surprising behaviour ensues
 *
 * Heuristics:
 *
 *   1. Source of truth is the regex `\\benv\\.[A-Z][A-Z0-9_]+`
 *      against `src/lib/server/config.ts`. The file is intentionally
 *      the ONLY direct env reader (workspace rule); enforcing scope
 *      keeps the check fast and noise-free. If a future module starts
 *      reading env directly, EITHER move it to config.ts OR extend
 *      the SOURCES array below — do not silently broaden the regex.
 *
 *   2. `.env.example` "presence" is liberal — both `KEY=value` and
 *      `# KEY=value` (commented optional defaults) count. The point
 *      is that the operator SEES the key, not that it has a value.
 *
 *   3. Allow-list `IGNORED_KEYS` for keys that come from elsewhere
 *      (docker-compose only, build-time only, externally injected).
 *      Keep that list short and commented.
 *
 * Exit codes:
 *   0 — no drift
 *   1 — drift detected (one or more keys missing from .env.example)
 *
 * Usage:
 *   node scripts/check-env-example.mjs           # human output
 *   node scripts/check-env-example.mjs --quiet   # CI output (drift only)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const QUIET = process.argv.includes('--quiet');

const SOURCES = [resolve(ROOT, 'src/lib/server/config.ts')];
const ENV_EXAMPLE = resolve(ROOT, '.env.example');

/**
 * Keys read by the running app that are intentionally NOT in
 * `.env.example`. Add new entries with a one-line reason — silent
 * additions defeat the point of the check.
 */
const IGNORED_KEYS = new Set([
	// Set by SvelteKit / framework when not present, fine to omit.
	'NODE_ENV',
]);

/**
 * @param {string} body
 * @returns {Set<string>}
 */
function extractEnvKeys(body) {
	// F-19-002: strip single-line comments before scanning so that
	// `// env.DEPRECATED_KEY` does not register as a required variable.
	const stripped = body
		.split('\n')
		.filter((line) => !line.trimStart().startsWith('//'))
		.join('\n');

	const keys = new Set();
	const re = /\benv\.([A-Z][A-Z0-9_]+)/g;
	let m;
	while ((m = re.exec(stripped)) !== null) {
		keys.add(m[1]);
	}
	return keys;
}

/**
 * @param {string} body
 * @returns {Set<string>}
 */
function extractDocumentedKeys(body) {
	const documented = new Set();
	for (const rawLine of body.split('\n')) {
		const line = rawLine.trim();
		if (!line) continue;
		// Match `KEY=anything` or `# KEY=anything` (commented optional default).
		const match = line.match(/^#?\s*([A-Z][A-Z0-9_]+)\s*=/);
		if (match) documented.add(match[1]);
	}
	return documented;
}

const expected = new Set();
for (const src of SOURCES) {
	const body = readFileSync(src, 'utf8');
	for (const key of extractEnvKeys(body)) expected.add(key);
}

let exampleBody;
try {
	exampleBody = readFileSync(ENV_EXAMPLE, 'utf8');
} catch (err) {
	if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
		console.error(`FAIL: .env.example not found at ${ENV_EXAMPLE}`);
		console.error("Create it from scratch or copy a teammate's .env.example.");
		console.error('Every env key read by config.ts must be documented there.');
		process.exit(1);
	}
	throw err;
}
const documented = extractDocumentedKeys(exampleBody);

const missing = [...expected]
	.filter((k) => !IGNORED_KEYS.has(k))
	.filter((k) => !documented.has(k))
	.sort();

if (missing.length === 0) {
	if (!QUIET) {
		console.log(`OK: .env.example documents all ${expected.size} env keys read by config.ts`);
	}
	process.exit(0);
}

console.error('FAIL: .env.example is out of sync with config.ts');
console.error('');
console.error('Missing env keys (read at runtime but absent from .env.example):');
for (const key of missing) console.error(`  - ${key}`);
console.error('');
console.error(
	'Action: add a documented entry (commented or with a sensible default) to .env.example.'
);
console.error('If a key is intentionally injected from elsewhere (CI only, framework only),');
console.error('add it to IGNORED_KEYS in scripts/check-env-example.mjs WITH A REASON.');
process.exit(1);
