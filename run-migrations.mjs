import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';

const execFileAsync = promisify(execFile);
import {
	getExpectedTables,
	diffMissingTables,
	getCriticalColumns,
	diffMissingColumns,
	getTypeChangedColumns,
	diffWrongTypeColumns,
} from './scripts/lib/expected-tables.mjs';

const MIGRATIONS_FOLDER = './src/lib/server/db/migrations';
const MIGRATIONS_SCHEMA = 'drizzle';
const MIGRATIONS_TABLE = '__drizzle_migrations';

/**
 * Query the actual physical tables present in the `public` schema. Used by
 * the drift-detection pre/post checks below.
 *
 * @param {ReturnType<typeof postgres>} client
 * @returns {Promise<Set<string>>}
 */
async function fetchPublicTableNames(client) {
	const rows = await client`
		SELECT tablename FROM pg_tables WHERE schemaname = 'public'
	`;
	return new Set(rows.map((r) => r.tablename));
}

/**
 * Query every (table, column) pair under the `public` schema. Used by the
 * column-level drift check below to detect the F-12-014 sub-case where a
 * table exists (table-check passes) but a column that one of its migrations
 * was supposed to ADD is silently missing.
 *
 * Returns a Set of `"<table>.<column>"` keys for fast membership testing.
 *
 * @param {ReturnType<typeof postgres>} client
 * @returns {Promise<Set<string>>}
 */
async function fetchPublicColumnKeys(client) {
	const rows = await client`
		SELECT table_name, column_name
		FROM information_schema.columns
		WHERE table_schema = 'public'
	`;
	return new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
}

/**
 * A3-M-32: map of "table.column" → information_schema data_type, for the
 * column-TYPE drift post-check (a stamped-but-unapplied type-changing ALTER).
 */
async function fetchPublicColumnTypes(client) {
	const rows = await client`
		SELECT table_name, column_name, data_type
		FROM information_schema.columns
		WHERE table_schema = 'public'
	`;
	return new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.data_type]));
}

/**
 * Lade `.env` aus dem CWD, falls vorhanden — analog zu `drizzle.config.ts`.
 * Im Docker-Container ist DATABASE_URL via `-e` gesetzt, dann ist das No-op.
 * Lokal sorgt das dafür, dass `yarn db:migrate` ohne explizites `source .env`
 * läuft. Nur Keys ohne Vorbelegung werden gesetzt — explizite ENV gewinnt.
 */
try {
	const envPath = path.resolve(process.cwd(), '.env');
	const envContent = fs.readFileSync(envPath, 'utf-8');
	for (const line of envContent.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const eqIndex = trimmed.indexOf('=');
		if (eqIndex === -1) continue;
		const key = trimmed.slice(0, eqIndex).trim();
		const value = trimmed.slice(eqIndex + 1).trim();
		if (!process.env[key]) process.env[key] = value;
	}
} catch {
	// Kein .env vorhanden – auf echte Umgebungsvariablen verlassen.
}

const url = process.env.DATABASE_URL;
if (!url) {
	console.error('ERROR: DATABASE_URL is not set');
	process.exit(1);
}

// ── DR-9: pre-migration snapshot ──────────────────────────────────────────────
// A bad migration can corrupt or drop data; without a snapshot taken *just
// before* it runs, the only fallback is the last scheduled (up-to-24h-old)
// backup. We take a verified pg_dump immediately before applying pending
// migrations and fail-closed if it can't be produced.
//
// Defaults ON in production (where DR-0 guarantees pg_dump is on PATH). For a
// local `yarn db:migrate` it is off unless BACKUP_PRE_MIGRATION=1, so dev
// migrations don't require libpq. Force off with BACKUP_PRE_MIGRATION=0.
const PRE_MIGRATION_SNAPSHOT =
	process.env.BACKUP_PRE_MIGRATION === '1' ||
	(process.env.NODE_ENV === 'production' && process.env.BACKUP_PRE_MIGRATION !== '0');
const BACKUP_PATH = process.env.BACKUP_PATH ?? '/backups/orimora';
const PG_DUMP_TIMEOUT_MS = parseInt(process.env.BACKUP_PG_DUMP_TIMEOUT_MS ?? '300000', 10);

/**
 * Take a verified custom-format dump named `pre-migration-<ts>.dump` in
 * BACKUP_PATH. The `pre-migration-` prefix keeps it (a) recognisable and (b)
 * retained — `rotateBackups()` only ever prunes `orimora-db-*`/`markdown-export-*`,
 * so a pre-migration snapshot is never auto-deleted. Throws on any failure; the
 * caller turns that into a fail-closed migration abort.
 */
async function snapshotBeforeMigration() {
	// F-22-004: keep the password off the command line — split it out and pass it
	// via PGPASSWORD, mirroring the backup service.
	let sanitisedUrl = url;
	let pgPassword;
	try {
		const parsed = new URL(url);
		pgPassword = parsed.password || undefined;
		parsed.password = '';
		sanitisedUrl = parsed.toString();
	} catch {
		// Non-URL DSN — pass through unchanged.
	}
	const env = pgPassword ? { ...process.env, PGPASSWORD: pgPassword } : process.env;

	const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
	const file = path.join(BACKUP_PATH, `pre-migration-${ts}.dump`);
	fs.mkdirSync(BACKUP_PATH, { recursive: true });

	console.log(`DR-9: taking pre-migration snapshot → ${file}`);
	try {
		await execFileAsync('pg_dump', ['--format=custom', `--file=${file}`, sanitisedUrl], {
			timeout: PG_DUMP_TIMEOUT_MS,
			env,
		});
		// DR-2 parity: a snapshot only counts if pg_restore can actually read it.
		await execFileAsync('pg_restore', ['--list', file], { timeout: PG_DUMP_TIMEOUT_MS });
	} catch (err) {
		// Don't leave a half-written dump occupying disk / masquerading as valid.
		fs.rmSync(file, { force: true });
		throw err;
	}
	console.log('DR-9: pre-migration snapshot verified.');
}

/**
 * CLI flag: `--repair` re-applies tagged repair migrations even when the
 * journal hash already says they ran. Use this when the column-level
 * drift post-check has flagged missing columns whose recovery migration
 * was stamped but never physically applied (F-12-014 class).
 *
 * Safe because the repair migrations themselves are 100 % idempotent
 * (IF NOT EXISTS / DO blocks throughout), so re-running them on a clean
 * DB is a no-op.
 */
const REPAIR_MODE = process.argv.includes('--repair');
const REPAIR_TAGS = new Set(['0058_repair_legacy_drift']);

console.log('Connecting to database...');
const sql = postgres(url, { max: 1, connect_timeout: 10, onnotice: () => {} });

try {
	const journalPath = `${MIGRATIONS_FOLDER}/meta/_journal.json`;
	if (!fs.existsSync(journalPath)) {
		throw new Error(`Journal not found: ${journalPath}`);
	}

	const journal = JSON.parse(fs.readFileSync(journalPath, 'utf-8'));
	const migrations = journal.entries.map((entry) => {
		const filePath = `${MIGRATIONS_FOLDER}/${entry.tag}.sql`;
		if (!fs.existsSync(filePath)) {
			throw new Error(`Migration file missing: ${filePath}`);
		}
		const content = fs.readFileSync(filePath, 'utf-8');
		return {
			tag: entry.tag,
			folderMillis: entry.when,
			hash: crypto.createHash('sha256').update(content).digest('hex'),
			statements: content
				.split('--> statement-breakpoint')
				.map((s) => s.trim())
				.filter(Boolean),
		};
	});

	console.log(`Found ${migrations.length} migrations in journal.`);

	await sql`CREATE SCHEMA IF NOT EXISTS ${sql.unsafe(MIGRATIONS_SCHEMA)}`;
	await sql`
		CREATE TABLE IF NOT EXISTS ${sql.unsafe(MIGRATIONS_SCHEMA)}.${sql.unsafe(MIGRATIONS_TABLE)} (
			id SERIAL PRIMARY KEY,
			hash TEXT NOT NULL,
			created_at BIGINT
		)
	`;

	const applied = await sql`
		SELECT hash, created_at FROM ${sql.unsafe(MIGRATIONS_SCHEMA)}.${sql.unsafe(MIGRATIONS_TABLE)}
	`;
	const appliedHashes = new Set(applied.map((r) => r.hash));

	/**
	 * Drift pre-check (fail-fast): if the journal claims that EVERY migration
	 * is already applied (hash-set ⊇ journal-set) but expected schema tables
	 * are missing, the DB is in the F-12-014 state — `__drizzle_migrations`
	 * lies, but the actual DDL never ran. Common causes: manual `DROP
	 * SCHEMA public CASCADE` that left the `drizzle` schema intact, branch
	 * switch with stale migration state, or a partially-rolled-back deploy.
	 *
	 * We only fail-fast when the journal is FULLY applied; partial state is
	 * the normal "fresh deploy" path and should fall through to the apply
	 * loop. Drift on partial state is detected by the post-check below.
	 */
	const journalHashes = new Set(migrations.map((m) => m.hash));
	const allJournalHashesApplied =
		journalHashes.size > 0 && [...journalHashes].every((h) => appliedHashes.has(h));

	const expectedTables = getExpectedTables();
	let driftAborted = false;

	if (allJournalHashesApplied) {
		const dbTables = await fetchPublicTableNames(sql);
		const missing = diffMissingTables(dbTables, expectedTables);
		if (missing.length > 0) {
			console.error('\nDB DRIFT DETECTED (pre-check):');
			console.error(`  Journal reports all ${migrations.length} migrations as applied,`);
			console.error(
				`  but ${missing.length} expected tables are missing from public schema:`
			);
			for (const t of missing) console.error(`    - ${t}`);
			console.error('\n  Likely cause: __drizzle_migrations was preserved while the');
			console.error('  public schema was dropped, or migrations failed silently.');
			console.error('\n  Recovery options:');
			console.error('    1. Fresh dev DB:   yarn db:reset:dev');
			console.error('    2. Re-stamp:       TRUNCATE drizzle.__drizzle_migrations;');
			console.error('                       then `yarn db:migrate`');
			console.error('    3. Inspect first:  yarn db:studio  (then decide)\n');
			process.exitCode = 1;
			driftAborted = true;
		}
	}

	let appliedCount = 0;
	let skippedCount = 0;

	// DR-9: snapshot BEFORE mutating an existing schema. Only when work will
	// actually be applied (pending migrations, or a --repair re-run of a stamped
	// migration) AND this isn't a fresh DB (`appliedHashes.size > 0` → there's
	// data to lose). A first-ever boot has nothing to snapshot.
	const pendingMigrations = migrations.filter((m) => !appliedHashes.has(m.hash));
	const willReapplyRepairs =
		REPAIR_MODE && migrations.some((m) => REPAIR_TAGS.has(m.tag) && appliedHashes.has(m.hash));
	const willApply = pendingMigrations.length > 0 || willReapplyRepairs;

	let snapshotFailed = false;
	if (!driftAborted && PRE_MIGRATION_SNAPSHOT && willApply && appliedHashes.size > 0) {
		try {
			await snapshotBeforeMigration();
		} catch (snapErr) {
			// pg_dump missing on a non-production box (dev `yarn db:migrate`): skip
			// rather than block local work. DR-0 ships it in the production image, so
			// in production a missing binary is a real problem → fall through to abort.
			if (snapErr.code === 'ENOENT' && process.env.NODE_ENV !== 'production') {
				console.warn(
					'\nDR-9: pg_dump not found — skipping pre-migration snapshot (non-production).'
				);
			} else {
				console.error('\nDR-9: pre-migration snapshot FAILED — refusing to migrate.');
				console.error(`  ${snapErr.message}`);
				console.error(
					'  Set BACKUP_PRE_MIGRATION=0 to bypass (NOT recommended in production).'
				);
				process.exitCode = 1;
				snapshotFailed = true;
			}
		}
	}

	for (const migration of driftAborted || snapshotFailed ? [] : migrations) {
		// --repair re-applies tagged repair migrations even when the
		// journal hash matches, so missing columns can drain without
		// hand-editing `__drizzle_migrations`. All such migrations MUST
		// be fully idempotent (IF NOT EXISTS / DO blocks).
		const isRepairTarget = REPAIR_MODE && REPAIR_TAGS.has(migration.tag);
		if (appliedHashes.has(migration.hash) && !isRepairTarget) {
			skippedCount++;
			continue;
		}
		if (isRepairTarget && appliedHashes.has(migration.hash)) {
			console.log(`Re-applying (--repair): ${migration.tag}`);
		}

		console.log(`Applying: ${migration.tag} (${migration.statements.length} statements)...`);

		/**
		 * PostgreSQL error codes that mean "this object already exists".
		 * Safe to skip — the schema change is already in place.
		 *   42710 = duplicate_object   (e.g. CREATE TYPE x already exists)
		 *   42P07 = duplicate_table    (CREATE TABLE x already exists)
		 *   42P16 = invalid_table_definition (rare, but some Pg versions use it)
		 *   42701 = duplicate_column   (ALTER TABLE ADD COLUMN x already exists)
		 */
		const ALREADY_EXISTS_CODES = new Set(['42710', '42P07', '42701', '42P16']);

		try {
			// First attempt: run as one transaction (fast path, works for fresh DBs).
			// In repair mode we may re-run a migration whose hash is already
			// stamped — skip the INSERT in that case so we don't double-stamp.
			const alreadyStamped = appliedHashes.has(migration.hash);
			await sql.begin(async (tx) => {
				for (const stmt of migration.statements) {
					await tx.unsafe(stmt);
				}
				if (!alreadyStamped) {
					await tx`
						INSERT INTO ${tx.unsafe(MIGRATIONS_SCHEMA)}.${tx.unsafe(MIGRATIONS_TABLE)}
						(hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})
					`;
				}
			});
			appliedCount++;
			console.log(`  OK: ${migration.tag}${alreadyStamped ? ' (re-applied)' : ''}`);
		} catch (firstErr) {
			if (!ALREADY_EXISTS_CODES.has(firstErr.code)) {
				// Not a "already exists" error — real failure, abort.
				console.error(`\nFAILED: ${migration.tag}`);
				console.error(`  Error: ${firstErr.message}`);
				if (firstErr.code) console.error(`  PG Code: ${firstErr.code}`);
				if (firstErr.detail) console.error(`  Detail: ${firstErr.detail}`);
				if (firstErr.hint) console.error(`  Hint: ${firstErr.hint}`);
				if (firstErr.position) console.error(`  Position: ${firstErr.position}`);

				if (firstErr.code === '42501' || firstErr.message?.includes('permission')) {
					console.error('\n  This migration requires elevated DB privileges.');
					console.error('  Connect as superuser and run the SQL manually, then retry.');
				}

				process.exitCode = 1;
				break;
			}

			// A3-M-31: "already exists" path — re-run statement-by-statement INSIDE
			// a transaction, with a SAVEPOINT per statement. An already-present
			// object rolls back just that statement (to its savepoint) and we
			// continue; a genuine error aborts the WHOLE migration so a partial
			// apply can never be left behind (and stamped as applied). Pre-fix each
			// statement auto-committed individually, so a hard error mid-way left a
			// half-migrated, unstamped schema that the (non-fatal) entrypoint then
			// booted on.
			console.log(
				`  Transaction failed (${firstErr.code}), retrying statement-by-statement (atomic)...`
			);
			let hardError = null;

			try {
				await sql.begin(async (tx) => {
					for (const stmt of migration.statements) {
						try {
							await tx.savepoint((sp) => sp.unsafe(stmt));
						} catch (stmtErr) {
							if (ALREADY_EXISTS_CODES.has(stmtErr.code)) {
								console.log(
									`  SKIP (already exists): ${stmt.slice(0, 80).replace(/\s+/g, ' ')}...`
								);
							} else {
								hardError = stmtErr;
								throw stmtErr; // abort the transaction → roll back the partial apply
							}
						}
					}

					// Stamp inside the SAME transaction so apply + stamp are atomic.
					if (!appliedHashes.has(migration.hash)) {
						await tx`
							INSERT INTO ${tx.unsafe(MIGRATIONS_SCHEMA)}.${tx.unsafe(MIGRATIONS_TABLE)}
							(hash, created_at) VALUES (${migration.hash}, ${migration.folderMillis})
						`;
					}
				});
			} catch (txErr) {
				hardError = hardError ?? txErr;
			}

			if (hardError) {
				console.error(`\nFAILED: ${migration.tag}`);
				console.error(`  Error: ${hardError.message}`);
				if (hardError.code) console.error(`  PG Code: ${hardError.code}`);
				process.exitCode = 1;
				break;
			}

			appliedCount++;
			console.log(`  OK (idempotent): ${migration.tag}`);
		}
	}

	/**
	 * Drift post-check: after a successful apply loop, every table the
	 * Drizzle schema declares must physically exist in the public schema.
	 * Catches the inverse F-12-014 case (migrations apply cleanly but a
	 * past migration silently dropped a table the schema still declares).
	 *
	 * Skipped if the apply loop already failed (we don't want a noisy
	 * second error stomping on the real one) or if the pre-check aborted.
	 */
	if (!process.exitCode && !driftAborted) {
		const dbTables = await fetchPublicTableNames(sql);
		const missing = diffMissingTables(dbTables, expectedTables);
		if (missing.length > 0) {
			console.error('\nDB DRIFT DETECTED (post-check, table-level):');
			console.error(`  All ${migrations.length} migrations applied successfully,`);
			console.error(`  but ${missing.length} expected tables are still missing:`);
			for (const t of missing) console.error(`    - ${t}`);
			console.error('\n  This means the schema declares tables that no migration creates,');
			console.error('  or a migration drops a table that the schema still declares.');
			console.error('  Add the missing CREATE TABLE migration or remove the schema entry.\n');
			process.exitCode = 1;
		}
	}

	/**
	 * Column-level drift post-check. Catches the F-12-014 sub-case where a
	 * non-idempotent `ALTER TABLE ... ADD COLUMN` was stamped as applied
	 * (hash recorded) but never physically ran on this environment.
	 *
	 * The curated list in scripts/lib/expected-tables.mjs covers every
	 * column from a historically non-idempotent migration plus a few
	 * anchor columns from idempotent migrations. Repair lives in
	 * src/lib/server/db/migrations/0058_repair_legacy_drift.sql — it
	 * re-issues the same DDL under IF NOT EXISTS, so re-running
	 * `yarn db:migrate` after a clean repair commit drains the drift
	 * without manual psql intervention.
	 *
	 * Skipped if any earlier check already failed so we surface the first
	 * problem cleanly instead of stacking errors.
	 */
	if (!process.exitCode && !driftAborted) {
		const dbColumns = await fetchPublicColumnKeys(sql);
		const missingColumns = diffMissingColumns(dbColumns, getCriticalColumns());
		if (missingColumns.length > 0) {
			console.error('\nDB DRIFT DETECTED (post-check, column-level):');
			console.error(`  All ${migrations.length} migrations applied successfully,`);
			console.error(`  but ${missingColumns.length} critical columns are still missing:`);
			for (const c of missingColumns) console.error(`    - ${c.table}.${c.column}`);
			console.error('\n  Likely cause: a non-idempotent ALTER TABLE migration was');
			console.error('  stamped as applied (hash in __drizzle_migrations) but the DDL');
			console.error('  never physically ran on this environment.');
			console.error('\n  Recovery (one command, idempotent):');
			console.error('    yarn db:repair');
			console.error('');
			console.error('  This re-applies the idempotent repair migration even when its');
			console.error('  hash is already stamped. If the drift persists after that, the');
			console.error('  affected column list above is NOT covered by the repair migration');
			console.error('  yet — add the missing ADD COLUMN IF NOT EXISTS statements to');
			console.error('  `src/lib/server/db/migrations/0058_repair_legacy_drift.sql` and');
			console.error('  the (table, column) pairs to `scripts/lib/expected-tables.mjs`.\n');
			process.exitCode = 1;
		}
	}

	/**
	 * A3-M-32: column-TYPE drift post-check. The existence checks above prove a
	 * column is present but not that it has the right type — a stamped-but-
	 * unapplied type-changing ALTER (e.g. `json`/`text[]` → `jsonb`) would be
	 * invisible. Assert the actual data_type for the curated type-changed set.
	 */
	if (!process.exitCode && !driftAborted) {
		const dbColumnTypes = await fetchPublicColumnTypes(sql);
		const wrongTypes = diffWrongTypeColumns(dbColumnTypes, getTypeChangedColumns());
		if (wrongTypes.length > 0) {
			console.error('\nDB DRIFT DETECTED (post-check, column-type):');
			console.error(`  All ${migrations.length} migrations applied successfully,`);
			console.error(`  but ${wrongTypes.length} columns have an unexpected data type —`);
			console.error('  likely a type-changing ALTER was stamped as applied (hash recorded)');
			console.error('  but never physically ran on this environment:');
			for (const c of wrongTypes) {
				console.error(
					`    - ${c.table}.${c.column}: expected ${c.expectedType}, found ${c.actualType}`
				);
			}
			console.error(
				'\n  Re-issue the ALTER ... SET DATA TYPE (idempotently) for the columns'
			);
			console.error(
				'  above, or correct the expected type in scripts/lib/expected-tables.mjs.\n'
			);
			process.exitCode = 1;
		}
	}

	if (!process.exitCode) {
		console.log(
			`\nAll migrations OK: ${appliedCount} applied, ${skippedCount} already up-to-date.`
		);
	}
} catch (err) {
	console.error('MIGRATION ERROR:', err.message);
	if (err.stack) console.error(err.stack);
	process.exitCode = 1;
} finally {
	await sql.end();
}
