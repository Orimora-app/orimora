/**
 * Backup integration tests — exercise the REAL pg_dump/pg_restore pipeline
 * against the test database. These cover DR-2 (integrity verification) and
 * DR-6 (partial-file cleanup) from the disaster-recovery requirements.
 *
 * The whole suite skips when the postgres client tools aren't on PATH (e.g. a
 * dev laptop without libpq) so the unit suite stays green locally; CI installs
 * postgresql-client-16 (DR-0) so the coverage is enforced there.
 */
import { describe, expect, it, beforeAll, afterAll, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	runDatabaseBackup,
	runUploadsBackup,
	runMarkdownExport,
	verifyDumpReadable,
	egressArtifact,
	rotateBackups,
} from './backup';
import { generateAgeKeypair } from './backup-encryption';
import { buildCollectionMarkdownZip } from './collection-zip';

const execFileAsync = promisify(execFile);

// DR-11: drive runMarkdownExport with a fake collection set + a stubbed
// zip-builder so we can deterministically fail a single collection without a
// broken DB. Only getDb + buildCollectionMarkdownZip are overridden; pg_dump /
// uploads / egress tests above keep the real modules (they never call getDb).
const mdMock = vi.hoisted(() => ({
	collections: [] as Array<{ id: string; teamId: string; name: string }>,
}));

vi.mock('../db', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../db')>();
	return {
		...actual,
		getDb: () => ({
			select: () => ({ from: () => Promise.resolve(mdMock.collections) }),
		}),
	};
});

vi.mock('./collection-zip', () => ({
	buildCollectionMarkdownZip: vi.fn(),
}));

const TEST_DATABASE_URL =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

async function hasTool(bin: string): Promise<boolean> {
	try {
		await execFileAsync(bin, ['--version']);
		return true;
	} catch {
		return false;
	}
}

// Top-level await: decide skip BEFORE the suite is registered.
const toolsAvailable = (await hasTool('pg_dump')) && (await hasTool('pg_restore'));
const tarAvailable = await hasTool('tar');
const egressAvailable =
	(await hasTool('rclone')) && (await hasTool('age')) && (await hasTool('age-keygen'));

describe.skipIf(!toolsAvailable)('backup integration — DR-2 verify + DR-6 cleanup', () => {
	let dir: string;

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), 'orimora-backup-'));
	});

	afterAll(async () => {
		if (dir) await rm(dir, { recursive: true, force: true });
	});

	it('DR-2: produces a dump that pg_restore can read, recorded as success', async () => {
		const record = await runDatabaseBackup({ dir, databaseUrl: TEST_DATABASE_URL });
		expect(record.type).toBe('db');
		expect(record.sizeBytes).toBeGreaterThan(0);

		const files = await readdir(dir);
		expect(files.some((f) => f === record.filename)).toBe(true);

		// The dump verified during the run; re-assert independently.
		await expect(
			verifyDumpReadable(join(dir, record.filename), 30_000)
		).resolves.toBeUndefined();

		const meta = JSON.parse(await readFile(join(dir, '.backup-metadata.json'), 'utf-8'));
		expect(meta.history[0]).toMatchObject({ type: 'db', success: true });
	}, 120_000); // dumps the whole DB — exceeds the 5s default under parallel load

	it('DR-2: verifyDumpReadable rejects a truncated/garbage dump', async () => {
		const bogus = join(dir, 'broken.dump');
		await writeFile(bogus, 'this is not a postgres custom-format archive');
		await expect(verifyDumpReadable(bogus, 30_000)).rejects.toBeDefined();
	});

	it('DR-6: a failed dump leaves no file behind and is recorded as failure', async () => {
		const failDir = await mkdtemp(join(tmpdir(), 'orimora-backup-fail-'));
		try {
			// Unroutable port → pg_dump errors out (after possibly creating a
			// partial file). DR-6 must remove any such file.
			const badUrl = 'postgresql://kb:wrong@127.0.0.1:1/knowledgebase';
			await expect(
				runDatabaseBackup({ dir: failDir, databaseUrl: badUrl })
			).rejects.toBeDefined();

			const dumps = (await readdir(failDir)).filter((f) => f.endsWith('.dump'));
			expect(dumps).toEqual([]);

			const meta = JSON.parse(
				await readFile(join(failDir, '.backup-metadata.json'), 'utf-8')
			);
			expect(meta.history[0]).toMatchObject({ type: 'db', success: false });
		} finally {
			await rm(failDir, { recursive: true, force: true });
		}
	});
});

describe.skipIf(!tarAvailable)('backup integration — DR-3 uploads/blobs', () => {
	it('archives the uploads tree and round-trips a file byte-identical', async () => {
		const backupDir = await mkdtemp(join(tmpdir(), 'orimora-uploads-bak-'));
		const uploadsDir = await mkdtemp(join(tmpdir(), 'orimora-uploads-src-'));
		const extractDir = await mkdtemp(join(tmpdir(), 'orimora-uploads-out-'));
		try {
			// A representative blob under attachments/{teamId}/.
			const teamDir = join(uploadsDir, 'attachments', 'team-123');
			await mkdir(teamDir, { recursive: true });
			const payload = Buffer.from('binary-attachment-content-✓');
			await writeFile(join(teamDir, 'photo.bin'), payload);

			const rec = await runUploadsBackup({ dir: backupDir, uploadsDir });
			// An explicit `uploadsDir` always archives locally — never the S3 skip path.
			expect(rec).not.toBeNull();
			if (!rec) throw new Error('expected a uploads backup record');
			expect(rec.type).toBe('uploads');
			expect(rec.sizeBytes).toBeGreaterThan(0);

			// Extract the archive and assert the file came back byte-for-byte.
			await execFileAsync('tar', ['-xzf', join(backupDir, rec.filename), '-C', extractDir]);
			const base = `${uploadsDir.split('/').pop()}`;
			const restored = await readFile(
				join(extractDir, base, 'attachments', 'team-123', 'photo.bin')
			);
			expect(restored.equals(payload)).toBe(true);

			const meta = JSON.parse(
				await readFile(join(backupDir, '.backup-metadata.json'), 'utf-8')
			);
			expect(meta.history[0]).toMatchObject({ type: 'uploads', success: true });
		} finally {
			await rm(backupDir, { recursive: true, force: true });
			await rm(uploadsDir, { recursive: true, force: true });
			await rm(extractDir, { recursive: true, force: true });
		}
	});
});

describe('markdown export — DR-11 (honest partial-failure reporting)', () => {
	const zipMock = vi.mocked(buildCollectionMarkdownZip);

	afterAll(() => {
		mdMock.collections = [];
		zipMock.mockReset();
	});

	it('records success when every collection exports', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'orimora-md-ok-'));
		try {
			mdMock.collections = [
				{ id: 'c1', teamId: 't1', name: 'Alpha' },
				{ id: 'c2', teamId: 't1', name: 'Beta' },
			];
			zipMock.mockReset();
			zipMock.mockImplementation(async (_db, _actor, id) => ({
				filename: `${id}.zip`,
				body: Buffer.from(`zip-${id}`),
			}));

			const rec = await runMarkdownExport({ dir });
			expect(rec.type).toBe('markdown');

			const meta = JSON.parse(await readFile(join(dir, '.backup-metadata.json'), 'utf-8'));
			expect(meta.history[0]).toMatchObject({ type: 'markdown', success: true });
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('records FAILURE when ≥1 collection fails (no silent green)', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'orimora-md-fail-'));
		try {
			mdMock.collections = [
				{ id: 'good', teamId: 't1', name: 'Good' },
				{ id: 'bad', teamId: 't1', name: 'Bad' },
			];
			zipMock.mockReset();
			zipMock.mockImplementation(async (_db, _actor, id) => {
				if (id === 'bad') throw new Error('simulated export failure');
				return { filename: `${id}.zip`, body: Buffer.from(`zip-${id}`) };
			});

			const rec = await runMarkdownExport({ dir });
			expect(rec.type).toBe('markdown');

			const meta = JSON.parse(await readFile(join(dir, '.backup-metadata.json'), 'utf-8'));
			// DR-11: a partial failure must be visible as a non-success run, not green.
			expect(meta.history[0]).toMatchObject({ type: 'markdown', success: false });
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe('rotateBackups — DR-6 retention (A3-H-22 uploads archives)', () => {
	it('prunes uploads-*.tar.gz beyond retention, mirroring DB-dump rotation', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'orimora-rotate-'));
		try {
			// 5 of each artifact type, lexically/chronologically ordered by name.
			const stamps = ['01', '02', '03', '04', '05'];
			for (const s of stamps) {
				await writeFile(join(dir, `orimora-db-2026-01-${s}_00-00-00.dump`), 'db');
				await writeFile(join(dir, `uploads-2026-01-${s}_00-00-00.tar.gz`), 'blob');
				await writeFile(join(dir, `pre-migration-2026-01-${s}_00-00-00.dump`), 'snap');
			}

			// retentionDaily 2 + retentionWeekly 1 → keep the 3 newest db/uploads;
			// retentionPreMigration 2 → keep the 2 newest snapshots.
			await rotateBackups({
				dir,
				retentionDaily: 2,
				retentionWeekly: 1,
				retentionPreMigration: 2,
			});

			const left = await readdir(dir);
			const uploadsLeft = left.filter((f) => f.startsWith('uploads-')).sort();
			const dbLeft = left.filter((f) => f.startsWith('orimora-db-')).sort();
			const snapsLeft = left.filter((f) => f.startsWith('pre-migration-')).sort();

			// A3-H-22: uploads are now rotated (pre-fix they grew unbounded).
			expect(uploadsLeft).toEqual([
				'uploads-2026-01-03_00-00-00.tar.gz',
				'uploads-2026-01-04_00-00-00.tar.gz',
				'uploads-2026-01-05_00-00-00.tar.gz',
			]);
			// A3-M-33: pre-migration snapshots are now bounded (pre-fix: never pruned).
			expect(snapsLeft).toEqual([
				'pre-migration-2026-01-04_00-00-00.dump',
				'pre-migration-2026-01-05_00-00-00.dump',
			]);
			// DB rotation unchanged (regression guard).
			expect(dbLeft).toHaveLength(3);
			expect(dbLeft).toContain('orimora-db-2026-01-05_00-00-00.dump');
			expect(dbLeft).not.toContain('orimora-db-2026-01-01_00-00-00.dump');
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe('backup egress — DR-4/DR-8 (no remote/hook → skipped)', () => {
	it('does nothing when neither remote nor hook is configured', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'orimora-egress-noop-'));
		try {
			await writeFile(join(dir, 'a.dump'), 'x');
			const outcome = await egressArtifact(join(dir, 'a.dump'), {
				remote: '',
				hook: '',
				publicKey: null,
			});
			expect(outcome).toMatchObject({
				encrypted: false,
				offsite: 'skipped',
				hook: 'skipped',
			});
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('A3-H-18: fail-closed — a configured remote with NO encryption key egresses nothing', async () => {
		const srcDir = await mkdtemp(join(tmpdir(), 'orimora-egress-failclosed-'));
		const remoteDir = await mkdtemp(join(tmpdir(), 'orimora-egress-failclosed-remote-'));
		try {
			const artifact = join(srcDir, 'orimora-db-secret.dump');
			const payload = 'plaintext-pii-must-not-leave';
			await writeFile(artifact, payload);

			// Destination configured, but no recipient key → must refuse, not ship.
			const outcome = await egressArtifact(artifact, {
				remote: remoteDir,
				hook: '',
				publicKey: null,
			});

			// Surfaces as a FAILED off-site state (operator alert), nothing encrypted.
			expect(outcome).toMatchObject({ encrypted: false, offsite: 'failed', hook: 'skipped' });

			// Critically: the remote received NOTHING — no plaintext, no .age.
			expect(await readdir(remoteDir)).toEqual([]);
			// The local artifact is untouched.
			expect((await readFile(artifact)).toString('utf-8')).toBe(payload);
		} finally {
			await rm(srcDir, { recursive: true, force: true });
			await rm(remoteDir, { recursive: true, force: true });
		}
	});
});

describe.skipIf(!egressAvailable)('backup egress — DR-4/DR-8 (rclone + age)', () => {
	it('encrypts then replicates to a local rclone remote; only the private key decrypts', async () => {
		const srcDir = await mkdtemp(join(tmpdir(), 'orimora-egress-src-'));
		const remoteDir = await mkdtemp(join(tmpdir(), 'orimora-egress-remote-'));
		const work = await mkdtemp(join(tmpdir(), 'orimora-egress-work-'));
		try {
			const { publicKey, privateKey } = await generateAgeKeypair();
			const artifact = join(srcDir, 'orimora-db-X.dump');
			const payload = 'pretend-this-is-a-pg-dump-✓';
			await writeFile(artifact, payload);

			// Local filesystem path IS a valid rclone remote — no cloud account needed.
			const outcome = await egressArtifact(artifact, {
				remote: remoteDir,
				hook: '',
				publicKey,
			});
			expect(outcome).toMatchObject({ encrypted: true, offsite: 'ok', hook: 'skipped' });
			expect(outcome.error).toBeUndefined();

			// The off-site copy exists, is encrypted, and round-trips via the private key.
			const offsite = join(remoteDir, 'orimora-db-X.dump.age');
			const enc = await readFile(offsite);
			expect(enc.toString('utf-8')).not.toContain(payload);

			const idFile = join(work, 'key.txt');
			await writeFile(idFile, privateKey);
			const { stdout } = await execFileAsync('age', ['-d', '-i', idFile, offsite]);
			expect(stdout).toBe(payload);

			// Egress-only: the local artifact stays plaintext, the temp .age is gone.
			expect((await readFile(artifact)).toString('utf-8')).toBe(payload);
			const leftover = (await readdir(srcDir)).filter((f) => f.endsWith('.age'));
			expect(leftover).toEqual([]);
		} finally {
			await rm(srcDir, { recursive: true, force: true });
			await rm(remoteDir, { recursive: true, force: true });
			await rm(work, { recursive: true, force: true });
		}
	});
});
