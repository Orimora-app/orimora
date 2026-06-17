import { defineConfig } from 'drizzle-kit';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Manually load .env for CLI context (drizzle-kit runs outside SvelteKit)
try {
	const envFile = readFileSync(resolve(process.cwd(), '.env'), 'utf-8');
	for (const line of envFile.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const eqIndex = trimmed.indexOf('=');
		if (eqIndex === -1) continue;
		const key = trimmed.slice(0, eqIndex).trim();
		const value = trimmed.slice(eqIndex + 1).trim();
		if (!process.env[key]) process.env[key] = value;
	}
} catch {
	// No .env file – rely on actual environment variables
}

export default defineConfig({
	schema: './src/lib/server/db/schema/index.ts',
	out: './src/lib/server/db/migrations',
	dialect: 'postgresql',
	dbCredentials: {
		url:
			process.env.DATABASE_URL ??
			'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase',
	},
	verbose: true,
	strict: true,
});
