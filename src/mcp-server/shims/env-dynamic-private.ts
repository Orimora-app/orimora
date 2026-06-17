/**
 * Shim replacing SvelteKit's $env/dynamic/private outside of SvelteKit context.
 * Loads .env file and exposes process.env as `env`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadDotEnv(): void {
	try {
		const envPath = resolve(process.cwd(), '.env');
		const content = readFileSync(envPath, 'utf-8');
		for (const line of content.split('\n')) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith('#')) continue;
			const eqIdx = trimmed.indexOf('=');
			if (eqIdx === -1) continue;
			const key = trimmed.slice(0, eqIdx).trim();
			const value = trimmed.slice(eqIdx + 1).trim();
			if (!process.env[key]) {
				process.env[key] = value;
			}
		}
	} catch {
		// .env file not found – rely on actual environment variables
	}
}

loadDotEnv();

export const env = process.env as Record<string, string | undefined>;
