#!/usr/bin/env node
/**
 * Dev/Test: leert die Ziel-PostgreSQL-Datenbank (alle Daten) und führt danach
 * `yarn db:migrate` aus – identisch zur empfohlenen „Option A“ in docs/database-migrations.md.
 *
 * Gefahr: Löscht alles in der DB aus DATABASE_URL. Nicht für Produktion.
 *
 * Nutzung:
 *   yarn db:reset:dev -- --yes
 *
 * Voraussetzung: DATABASE_URL (z. B. .env im Projektroot). Standard-Fallback wie drizzle.config.ts.
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import postgres from 'postgres';
import { loadEnv } from './lib/load-env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
loadEnv(resolve(root, '.env'));

const databaseUrl =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

if (!process.argv.includes('--yes')) {
	console.error(`
db-reset-dev: Refuses to run without --yes (this deletes all data in the target database).

  yarn db:reset:dev -- --yes

Database: ${databaseUrl.replace(/:[^:@/]+@/, ':****@')}
`);
	process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1 });

try {
	console.log('Dropping drizzle + public schemas…');
	await sql.unsafe(`DROP SCHEMA IF EXISTS "drizzle" CASCADE`);
	await sql.unsafe(`DROP SCHEMA IF EXISTS "public" CASCADE`);
	await sql.unsafe(`CREATE SCHEMA "public"`);
	await sql.unsafe(`GRANT ALL ON SCHEMA "public" TO PUBLIC`);
	console.log('Schemas reset. Running migrations…');
} finally {
	await sql.end({ timeout: 5 });
}

execSync('yarn db:migrate', {
	cwd: root,
	stdio: 'inherit',
	env: { ...process.env, FORCE_COLOR: '1' },
});

console.log('Done. Database is empty except migrated schema.');
