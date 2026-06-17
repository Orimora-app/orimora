/**
 * F-12-012: shared .env loader for dev/tooling scripts.
 *
 * Reads the project-root `.env` file (if present) and injects any vars that
 * are not already set in `process.env`. Existing env takes precedence so that
 * CI/production always wins over the local file.
 *
 * Usage (in any scripts/*.mjs):
 *   import { loadEnv } from './lib/load-env.mjs';
 *   loadEnv();   // call before first process.env access
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
/** Absolute path to the repository root (two directories up from scripts/lib/). */
export const repoRoot = resolve(scriptDir, '..', '..');

/**
 * Load `.env` from the project root into `process.env`.
 * - Only sets variables that are not already defined.
 * - Ignores blank lines and `#`-comments.
 * - Strips surrounding single- or double-quotes from values.
 */
export function loadEnv(envPath = resolve(repoRoot, '.env')) {
	if (!existsSync(envPath)) return;
	for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const eqIndex = trimmed.indexOf('=');
		if (eqIndex === -1) continue;
		const key = trimmed.slice(0, eqIndex).trim();
		let value = trimmed.slice(eqIndex + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		if (!process.env[key]) process.env[key] = value;
	}
}
