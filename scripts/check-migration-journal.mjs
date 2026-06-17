#!/usr/bin/env node
/**
 * Migration journal consistency check.
 *
 * Runs in CI (via `yarn lint`) to catch silent drift in
 * `src/lib/server/db/migrations/meta/_journal.json` before it makes it to a
 * fresh deployment. Drizzle's custom runner uses content hashes for tracking
 * (so file-renames don't break things) but the journal is still the
 * source-of-truth for migration ORDER, and ordering bugs are subtle.
 *
 * Checks performed:
 *
 *   1. Every entry in the journal has a corresponding `<tag>.sql` file on
 *      disk. A missing file means the journal references a migration that
 *      was deleted but never replaced — fresh DBs would crash on `migrate`.
 *
 *   2. Every `<NNNN>_*.sql` file in the active migrations directory has a
 *      journal entry. A loose file means someone added a SQL file but
 *      forgot to regenerate the journal — that migration would never run.
 *
 *   3. Journal indices are strictly increasing 0..N-1 with no gaps. A
 *      gap or out-of-order entry breaks Drizzle's ORDER BY idx logic.
 *
 *   4. Tag prefixes (`<NNNN>_`) appear at most once. Two migrations with
 *      tag `0025_*` are not strictly broken (the runner uses idx) but they
 *      are a confusion vector for any human inspecting the directory and
 *      a tooling hazard for future drizzle-kit upgrades. We emit a warning
 *      (non-fatal) so the team can plan a cleanup without blocking CI.
 *
 *   5. Each journal entry has a corresponding `meta/<idx-padded>_snapshot.json`
 *      file. Drizzle's `db:generate` command needs the LAST snapshot to
 *      compute the diff for the NEXT migration. If snapshots fall behind the
 *      journal (as happened during the 0037–0047 hand-written-migration
 *      sprint), `drizzle-kit generate` re-emits every accumulated change as
 *      one giant new migration. This check warns loudly so the next person
 *      to touch the schema knows they have to hand-write or backfill.
 *      Non-fatal because the runtime path (`db:migrate`) does not need
 *      snapshots — only the generator does.
 *
 *   6. Schema declares tables that some migration must create. Cross-check
 *      between `src/lib/server/db/schema/*.ts` (`pgTable(...)` calls) and
 *      the union of `CREATE TABLE` patterns in active SQL files. A table
 *      declared in the TS schema but never created by any active migration
 *      is a fresh-DB-breaker and is reported as an error.
 *
 * Exit codes:
 *   0  → no errors (warnings printed to stderr but do not fail the build)
 *   1  → at least one error
 *   2  → no errors but at least one warning, AND --strict was passed
 *
 * Usage:
 *   node scripts/check-migration-journal.mjs              # human output
 *   node scripts/check-migration-journal.mjs --quiet      # CI output
 *   node scripts/check-migration-journal.mjs --strict     # warnings fail
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExpectedTables } from './lib/expected-tables.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', 'src', 'lib', 'server', 'db', 'migrations');
const META_DIR = join(MIGRATIONS_DIR, 'meta');
const JOURNAL_PATH = join(META_DIR, '_journal.json');

const args = new Set(process.argv.slice(2));
const QUIET = args.has('--quiet');
const STRICT = args.has('--strict');

const errors = [];
const warnings = [];

function info(msg) {
	if (!QUIET) console.log(msg);
}

function fail(msg) {
	errors.push(msg);
}

function warn(msg) {
	warnings.push(msg);
}

if (!existsSync(JOURNAL_PATH)) {
	console.error(`Journal not found at ${JOURNAL_PATH}`);
	process.exit(1);
}

const journal = JSON.parse(readFileSync(JOURNAL_PATH, 'utf-8'));
const entries = journal.entries ?? [];

info(`Loaded ${entries.length} entries from _journal.json`);

// 1 + 3: index strictly increasing 0..N-1 with no gaps
for (let i = 0; i < entries.length; i++) {
	if (entries[i].idx !== i) {
		fail(
			`Journal idx mismatch at position ${i}: expected idx=${i}, got idx=${entries[i].idx} (tag=${entries[i].tag})`
		);
	}
}

// 1: each tag has a SQL file
for (const entry of entries) {
	const sqlPath = join(MIGRATIONS_DIR, `${entry.tag}.sql`);
	if (!existsSync(sqlPath)) {
		fail(`Journal references ${entry.tag}.sql but file is missing on disk`);
	}
}

// 2: each <NNNN>_*.sql file has a journal entry
const sqlFiles = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_/.test(f) && f.endsWith('.sql'));
const journalTags = new Set(entries.map((e) => e.tag));
for (const file of sqlFiles) {
	const tag = file.replace(/\.sql$/, '');
	if (!journalTags.has(tag)) {
		fail(`SQL file ${file} exists on disk but has no journal entry`);
	}
}

// 4: tag prefix uniqueness (warning only)
const prefixCounts = new Map();
for (const entry of entries) {
	const prefix = entry.tag.match(/^\d{4}/)?.[0];
	if (!prefix) continue;
	const list = prefixCounts.get(prefix) ?? [];
	list.push(entry.tag);
	prefixCounts.set(prefix, list);
}
for (const [prefix, tags] of prefixCounts) {
	if (tags.length > 1) {
		warn(
			`Tag prefix "${prefix}" appears in ${tags.length} entries: ${tags.join(', ')}. ` +
				`Drizzle uses idx for order so this is not strictly broken, but consider ` +
				`renumbering one of them at the next clean opportunity.`
		);
	}
}

// 5: each journal entry has a snapshot file (warning — needed for db:generate
//    but not for db:migrate, so we don't block the lint gate)
//
//    Drizzle names snapshots after the tag PREFIX (`<NNNN>_snapshot.json`),
//    not the journal idx — verified against the existing files. The two
//    diverge whenever a migration was renumbered (e.g. consolidation of
//    0010–0020 into 0022) so we map by prefix not by idx.
const snapshotFiles = existsSync(META_DIR)
	? new Set(readdirSync(META_DIR).filter((f) => /^\d{4}_snapshot\.json$/.test(f)))
	: new Set();
const missingSnapshots = [];
for (const entry of entries) {
	const prefix = entry.tag.match(/^\d{4}/)?.[0];
	if (!prefix) continue;
	const expected = `${prefix}_snapshot.json`;
	if (!snapshotFiles.has(expected)) {
		missingSnapshots.push({ tag: entry.tag, expected });
	}
}
if (missingSnapshots.length > 0) {
	const sample = missingSnapshots
		.slice(0, 5)
		.map((m) => `${m.expected} (tag=${m.tag})`)
		.join(', ');
	const more = missingSnapshots.length > 5 ? ` + ${missingSnapshots.length - 5} more` : '';
	warn(
		`${missingSnapshots.length} journal entries lack a meta/<prefix>_snapshot.json. ` +
			`Examples: ${sample}${more}. ` +
			`drizzle-kit generate will treat the next schema diff as cumulative ` +
			`across all missing snapshots and emit one oversized migration. ` +
			`Hand-write migrations or backfill snapshots before db:generate. ` +
			`See migrations/README.md "Snapshot drift".`
	);
}

// 6: every TS-schema table is created by some active SQL migration
const expectedTables = getExpectedTables();
const createdTables = new Set();
const sqlFilesForCreate = readdirSync(MIGRATIONS_DIR).filter(
	(f) => /^\d{4}_/.test(f) && f.endsWith('.sql')
);
// F-19-003: accept both bare lowercase and quoted mixed-case identifiers;
// always normalise to lowercase for the set-membership check (getExpectedTables
// returns lowercase names exclusively).
const CREATE_TABLE_RE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
for (const file of sqlFilesForCreate) {
	const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf-8');
	for (const match of sql.matchAll(CREATE_TABLE_RE)) {
		createdTables.add(match[1].toLowerCase()); // normalise to match getExpectedTables() output
	}
}
const orphanTables = expectedTables.filter((t) => !createdTables.has(t));
if (orphanTables.length > 0) {
	fail(
		`Schema declares ${orphanTables.length} table(s) that no active migration creates: ` +
			orphanTables.join(', ') +
			`. A fresh DB would be missing these tables. Add CREATE TABLE migrations or ` +
			`remove the entries from src/lib/server/db/schema/.`
	);
}

if (errors.length === 0 && warnings.length === 0) {
	info('Migration journal: OK');
	process.exit(0);
}

if (warnings.length > 0) {
	console.warn(`\nMigration journal warnings (${warnings.length}):`);
	for (const w of warnings) console.warn(`  - ${w}`);
}

if (errors.length > 0) {
	console.error(`\nMigration journal errors (${errors.length}):`);
	for (const e of errors) console.error(`  - ${e}`);
	process.exit(1);
}

// Warnings only — exit 0 by default so `yarn lint` stays green on known
// historical issues (e.g. the documented 0025 tag collision). Pass
// --strict to fail on any warning, useful for one-off cleanups.
process.exit(STRICT ? 2 : 0);
