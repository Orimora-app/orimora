/**
 * DR-1 — the backup test that actually matters: a full round-trip restore.
 *
 * seed a uniquely-marked document → runDatabaseBackup → create a throwaway DB →
 * pg_restore the dump into it → assert (a) the marked document survives intact
 * and (b) the restored table set equals the source's (the source IS the migrated
 * DB, so this proves "restored schema == current migration state").
 *
 * Skips unless pg_dump/pg_restore are present AND the role may CREATE DATABASE
 * (CI installs the PG16 client per DR-0 and runs as a superuser). We assert a
 * business invariant rather than global row counts on purpose: other test files
 * run in parallel against the same database, so global counts would be flaky.
 */
import { describe, expect, it, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import * as schema from '#lib/server/db/schema/index.ts';
import { collections, documents, users, teams } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, takeFirst } from '../../../tests/helpers/db';
import { runDatabaseBackup } from './backup';

const execFileAsync = promisify(execFile);
const SOURCE_URL =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

async function hasTool(bin: string): Promise<boolean> {
	try {
		await execFileAsync(bin, ['--version']);
		return true;
	} catch {
		return false;
	}
}

async function canRoundTrip(): Promise<boolean> {
	if (!(await hasTool('pg_dump')) || !(await hasTool('pg_restore'))) return false;
	const probe = postgres(SOURCE_URL, { max: 1 });
	try {
		const r =
			await probe`SELECT (rolsuper OR rolcreatedb) AS can FROM pg_roles WHERE rolname = current_user`;
		return Boolean(r[0]?.can);
	} catch {
		return false;
	} finally {
		await probe.end({ timeout: 5 });
	}
}

const enabled = await canRoundTrip();

function withDbName(url: string, name: string): string {
	const u = new URL(url);
	u.pathname = `/${name}`;
	return u.toString();
}

function splitPassword(url: string): { url: string; password?: string } {
	try {
		const u = new URL(url);
		const password = u.password || undefined;
		u.password = '';
		return { url: u.toString(), password };
	} catch {
		return { url };
	}
}

async function publicTables(sql: postgres.Sql): Promise<string[]> {
	const rows = await sql`
		SELECT table_name FROM information_schema.tables
		WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
		ORDER BY table_name`;
	return rows.map((r) => r.table_name as string);
}

describe.skipIf(!enabled)('backup round-trip restore — DR-1', () => {
	// Keep the connection footprint minimal — this file is the only backup test
	// that opens pools against the shared test DB, and the full suite runs many
	// pools in parallel. max:1 + a generous connect timeout avoids tipping the
	// server's connection limit under peak load.
	const admin = postgres(SOURCE_URL, { max: 1, connect_timeout: 30 });
	const db = drizzle(admin, { schema });

	let dir: string | undefined;
	let restoreDbName: string | undefined;
	let seededTeamId: string | undefined;

	afterAll(async () => {
		// Best-effort teardown: drop the throwaway DB, delete the committed seed,
		// remove the temp dir. Order matters (children before parents).
		if (restoreDbName) {
			await admin`DROP DATABASE IF EXISTS ${admin(restoreDbName)} WITH (FORCE)`.catch(
				() => {}
			);
		}
		if (seededTeamId) {
			await db
				.delete(documents)
				.where(eq(documents.teamId, seededTeamId))
				.catch(() => {});
			await db
				.delete(collections)
				.where(eq(collections.teamId, seededTeamId))
				.catch(() => {});
			await db
				.delete(users)
				.where(eq(users.teamId, seededTeamId))
				.catch(() => {});
			await db
				.delete(teams)
				.where(eq(teams.id, seededTeamId))
				.catch(() => {});
		}
		if (dir) await rm(dir, { recursive: true, force: true });
		await admin.end({ timeout: 5 });
	});

	// Heavy: dumps the whole DB + CREATE DATABASE + pg_restore. The default 5s
	// vitest timeout is exceeded under full-suite parallel I/O load (≈1.3s solo).
	it('dump → fresh DB → restore reproduces the marked document and table set', async () => {
		// ── Seed a uniquely-marked document (committed, so the dump captures it) ──
		const marker = randomUUID();
		const { team, user } = await seedTestTeam(`dr1-${marker.slice(0, 8)}`, db);
		seededTeamId = team.id;
		const collection = takeFirst(
			await db
				.insert(collections)
				.values({ teamId: team.id, name: 'DR1', createdById: user.id })
				.returning()
		);
		const docTitle = `DR1-${marker}`;
		const doc = takeFirst(
			await db
				.insert(documents)
				.values({
					teamId: team.id,
					collectionId: collection.id,
					createdById: user.id,
					title: docTitle,
				})
				.returning()
		);

		// ── Backup ──
		dir = await mkdtemp(join(tmpdir(), 'orimora-dr1-'));
		const rec = await runDatabaseBackup({ dir, databaseUrl: SOURCE_URL });
		const dumpPath = join(dir, rec.filename);

		const srcTables = await publicTables(admin);

		// ── Fresh throwaway DB + restore ──
		restoreDbName = `orimora_dr1_${process.pid}_${Date.now()}`;
		await admin`CREATE DATABASE ${admin(restoreDbName)}`;
		const restoreUrl = withDbName(SOURCE_URL, restoreDbName);
		const { url: sanitized, password } = splitPassword(restoreUrl);
		await execFileAsync(
			'pg_restore',
			['--no-owner', '--no-privileges', `--dbname=${sanitized}`, dumpPath],
			{
				env: password ? { ...process.env, PGPASSWORD: password } : process.env,
				timeout: 120_000,
			}
		);

		// ── Assert against the restored DB ──
		const restored = postgres(restoreUrl, { max: 1, connect_timeout: 30 });
		try {
			const restoredTables = await publicTables(restored);
			expect(restoredTables).toEqual(srcTables); // schema == current migration state

			const found = await restored`
				SELECT id, title, team_id FROM documents WHERE id = ${doc.id}`;
			expect(found).toHaveLength(1);
			expect(found[0]?.title).toBe(docTitle);
			expect(found[0]?.team_id).toBe(team.id);
		} finally {
			await restored.end({ timeout: 5 });
		}
	}, 120_000);
});
