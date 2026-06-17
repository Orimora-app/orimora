/**
 * F-16-001: drift-detection for the generated OpenAPI spec.
 *
 * Single source of truth: `docs/scripts/generate-openapi.mjs` (Code-First,
 * Zod-derived). The committed `docs/public/openapi.json` MUST match what the
 * generator produces — otherwise downstream consumers (Starlight docs site,
 * n8n integration, external API clients) get a stale contract.
 *
 * CI usage: `node docs/scripts/check-openapi-drift.mjs` → exit 1 on drift.
 * Fix workflow: re-run `node docs/scripts/generate-openapi.mjs` + commit.
 *
 * The legacy `openapi/orimora-v1.yaml` is intentionally NOT checked here —
 * it is hand-authored (3.0.3, v0.1.0) and predates the Code-First migration.
 * See `openapi/README.md` for the SSOT decision and deprecation timeline.
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const COMMITTED = resolve(__dirname, '../public/openapi.json');
const GENERATOR = resolve(__dirname, 'generate-openapi.mjs');

// Run the generator into a sandbox tmpdir so we never overwrite the committed
// file. The generator writes to a fixed path, so we patch it via env-driven
// indirection: read the script, replace the OUT path, eval in a subprocess.
//
// Simpler approach: import the generator's pure schema definitions and
// re-generate in-memory. But the generator currently bottoms out in writeFileSync;
// a side-effect-free export would be a separate refactor. For now we run the
// generator AS-IS (it WILL overwrite the committed file), then diff what got
// written against what was committed via git.
const beforeGen = readFileSync(COMMITTED, 'utf-8');

const generated = spawnSync('node', [GENERATOR], { encoding: 'utf-8' });
if (generated.status !== 0) {
	// Friendly hint for the most common cause: docs/ deps not installed in
	// the current environment (e.g. root yarn install ran, docs/ skipped).
	// The generator imports `@asteasolutions/zod-to-openapi` from docs/, so
	// MODULE_NOT_FOUND for that package is a clear setup issue, not drift.
	const stderr = generated.stderr ?? '';
	if (stderr.includes('@asteasolutions/zod-to-openapi')) {
		console.error('check-openapi-drift: docs/ dependencies are not installed.');
		console.error('  Fix: run `yarn --cwd docs install` before invoking this script.');
		console.error(
			'       (CI/lint installs them automatically — see .github/workflows/ci.yml)'
		);
		process.exit(2);
	}
	console.error('generate-openapi.mjs failed:', stderr);
	process.exit(2);
}

const afterGen = readFileSync(COMMITTED, 'utf-8');

// Always restore the committed version so the drift-check has zero side effects
// — otherwise a CI failure would leave the file modified in the workspace.
writeFileSync(COMMITTED, beforeGen, 'utf-8');

if (beforeGen === afterGen) {
	console.log('OpenAPI spec is up to date.');
	process.exit(0);
}

// Drift detected — emit a short summary instead of dumping the whole diff.
console.error('OpenAPI drift detected: docs/public/openapi.json is stale.');
console.error('  Committed size : %d bytes', beforeGen.length);
console.error('  Generator size : %d bytes', afterGen.length);
console.error('');
console.error('Fix: re-run `node docs/scripts/generate-openapi.mjs` and commit the result.');
console.error('     The Code-First generator is the single source of truth (F-16-001).');
process.exit(1);
