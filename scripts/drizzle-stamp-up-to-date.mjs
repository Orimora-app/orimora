#!/usr/bin/env node
/**
 * Synchronisiert `drizzle.__drizzle_migrations` mit dem aktuellen Journal,
 * wenn die DB ein Schema enthält, das nicht (mehr) zum Tracking passt.
 *
 * Typischer Anlass: Migrationen wurden umbenannt/umgeschrieben/archiviert.
 * Die DB-Hashes sind dann „stale" und der Runner versucht bestehende Tabellen
 * neu anzulegen → 42P07 / 42710 (already exists). Dieses Script stempelt
 * fehlende Journal-Einträge **additiv** als angewendet, ohne destruktive
 * Operationen.
 *
 * Modi
 * -----
 *   (default)            Stempelt alle Einträge **außer dem letzten** als
 *                        angewendet. Anschließend wendet `yarn db:migrate`
 *                        nur noch die neueste Migration an.
 *   --through-tag <tag>  Stempelt alle Einträge bis **einschließlich** dem
 *                        angegebenen Tag.
 *   --all                Stempelt alle Einträge des Journals (auch die
 *                        neueste). Nutzen, wenn die letzte Migration manuell
 *                        außerhalb des Runners eingespielt wurde.
 *   --dry-run            Zeigt nur an, was geschrieben würde — kein Write.
 *
 * Voraussetzung: `DATABASE_URL` (z. B. via `.env` im Projektroot).
 *
 * Beispiele
 * ---------
 *   node scripts/drizzle-stamp-up-to-date.mjs
 *   node scripts/drizzle-stamp-up-to-date.mjs --dry-run
 *   node scripts/drizzle-stamp-up-to-date.mjs --through-tag 0036_brainy_yellowjacket
 *   node scripts/drizzle-stamp-up-to-date.mjs --all
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { loadEnv } from './lib/load-env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

// F-12-012: .env loading via shared helper (was duplicated inline).
loadEnv(resolve(root, '.env'));

const databaseUrl =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

// ── CLI ───────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const dryRun = flags.has('--dry-run');
const all = flags.has('--all');
let throughTag = null;
const tagIdx = args.indexOf('--through-tag');
if (tagIdx !== -1 && args[tagIdx + 1]) throughTag = args[tagIdx + 1];

if (all && throughTag) {
	console.error('ERROR: --all and --through-tag are mutually exclusive.');
	process.exit(1);
}

// ── Journal ───────────────────────────────────────────────────────────────
const migrationsDir = resolve(root, 'src/lib/server/db/migrations');
const journal = JSON.parse(readFileSync(resolve(migrationsDir, 'meta/_journal.json'), 'utf-8'));

let targetEntries;
if (all) {
	targetEntries = journal.entries;
} else if (throughTag) {
	const idx = journal.entries.findIndex((e) => e.tag === throughTag);
	if (idx === -1) {
		console.error(`ERROR: tag "${throughTag}" not found in journal.`);
		process.exit(1);
	}
	targetEntries = journal.entries.slice(0, idx + 1);
} else {
	if (journal.entries.length < 2) {
		console.error('ERROR: journal needs at least 2 entries for default mode (all-but-last).');
		process.exit(1);
	}
	targetEntries = journal.entries.slice(0, -1);
}

const targetHashes = targetEntries.map((e) => {
	const body = readFileSync(resolve(migrationsDir, `${e.tag}.sql`), 'utf-8');
	return { tag: e.tag, when: e.when, hash: createHash('sha256').update(body).digest('hex') };
});

// ── Run ───────────────────────────────────────────────────────────────────
const sql = postgres(databaseUrl, { max: 1 });

try {
	const existingRows = await sql`SELECT hash FROM drizzle.__drizzle_migrations`;
	const existingHashes = new Set(existingRows.map((r) => r.hash));

	// "Orphan" = DB-Eintrag, dessen Hash zu KEINEM aktuellen Journal-Eintrag passt
	// (typischerweise umgeschriebene oder gelöschte Migrationen). Harmlos —
	// der Runner prüft nur Membership der aktuellen Hashes.
	const journalHashes = new Set(
		journal.entries.map((e) => {
			const body = readFileSync(resolve(migrationsDir, `${e.tag}.sql`), 'utf-8');
			return createHash('sha256').update(body).digest('hex');
		})
	);
	const orphanCount = [...existingHashes].filter((h) => !journalHashes.has(h)).length;

	const missing = targetHashes.filter((t) => !existingHashes.has(t.hash));
	const alreadyStamped = targetHashes.filter((t) => existingHashes.has(t.hash));

	console.log(
		`Mode:            ${all ? '--all' : throughTag ? `--through-tag ${throughTag}` : 'default (all-but-last)'}`
	);
	console.log(
		`Targets:         ${targetHashes.length} journal entr${targetHashes.length === 1 ? 'y' : 'ies'}`
	);
	console.log(`  already in DB: ${alreadyStamped.length}`);
	console.log(`  missing:       ${missing.length}`);
	console.log(
		`Orphan DB rows:  ${orphanCount} (stale hashes from rewritten migrations — harmless)`
	);

	if (missing.length === 0) {
		console.log('\nNothing to stamp. DB tracking is up to date.');
		process.exit(0);
	}

	console.log('\nWill stamp:');
	for (const m of missing) {
		console.log(`  ${m.tag.padEnd(36)} when=${m.when} hash=${m.hash.slice(0, 12)}…`);
	}

	if (dryRun) {
		console.log('\n[--dry-run] No changes written.');
		process.exit(0);
	}

	await sql.begin(async (tx) => {
		for (const m of missing) {
			await tx`
				INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
				VALUES (${m.hash}, ${m.when})
			`;
		}
	});

	console.log(
		`\nStamped ${missing.length} migration(s). Run \`yarn db:migrate\` to apply any remaining migrations.`
	);
} catch (err) {
	console.error('FAILED:', err.message);
	if (err.code) console.error('  PG Code:', err.code);
	if (err.detail) console.error('  Detail:', err.detail);
	process.exitCode = 1;
} finally {
	await sql.end({ timeout: 2 });
}
