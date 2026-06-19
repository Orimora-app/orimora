import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
	mkdir,
	mkdtemp,
	readdir,
	rename,
	rm,
	stat,
	unlink,
	writeFile,
	readFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import pLimit from 'p-limit';
import { config } from '../config';
import { logger } from '../logger';
import { getErrorTracker } from '../observability/error-tracker';
import { getDb } from '../db';
import { collections } from '../db/schema';
import { buildCollectionMarkdownZip } from './collection-zip';
import { makeSystemActor } from './access-control';
import { safeResolveInside } from '../utils/path-containment';
import { getBackupPublicKey, encryptFileToAge } from './backup-encryption';
import { resolveOffsite, scrubRcloneError } from './backup-offsite';
import { getStorage } from './storage';
import { getUploadsBackupMode } from './backup-uploads-mode';

const execFileAsync = promisify(execFile);

export type BackupKind = 'db' | 'markdown' | 'uploads';

export interface BackupRecord {
	filename: string;
	type: BackupKind;
	sizeBytes: number;
	createdAt: Date;
}

export interface BackupStatus {
	enabled: boolean;
	backupPath: string;
	schedule: string;
	lastBackup: BackupRecord | null;
	recentBackups: BackupRecord[];
	healthOk: boolean;
	healthMessage: string;
	/** The most recent run attempt (success OR failure) — so the UI can surface a failed backup. */
	lastRun: { at: string; type: BackupKind; success: boolean } | null;
	/** DR-4: whether an off-site target (rclone remote or post-hook) is configured. */
	offsiteConfigured: boolean;
	/** DR-4/DR-8: result of the last off-site/egress attempt, if any. */
	lastEgress: {
		at: string;
		encrypted: boolean;
		offsite: EgressStatus;
		hook: EgressStatus;
	} | null;
}

const METADATA_FILE = '.backup-metadata.json';

type EgressStatus = 'ok' | 'failed' | 'skipped';

interface BackupMetadata {
	lastRun: string | null;
	history: Array<{
		filename: string;
		type: BackupKind;
		sizeBytes: number;
		createdAt: string;
		success: boolean;
	}>;
	/** DR-4/DR-8: result of the last off-site/egress attempt (for the health check). */
	lastEgress?: {
		at: string;
		encrypted: boolean;
		offsite: EgressStatus;
		hook: EgressStatus;
	};
}

async function ensureBackupDir(dir: string = config.backup.path): Promise<string> {
	await mkdir(dir, { recursive: true });
	return dir;
}

/**
 * DR-2: verify a freshly written custom-format dump is actually a readable
 * archive before we trust it. `pg_restore --list` parses the dump's table of
 * contents in milliseconds and exits non-zero on a truncated/corrupt file —
 * exactly the failure mode an aborted `pg_dump` (e.g. timeout on a growing DB,
 * see F-22-009) leaves behind. Without this, `success: true` means only
 * "pg_dump exited 0", and a recent-but-broken dump still reads as healthy.
 */
export async function verifyDumpReadable(filepath: string, timeoutMs: number): Promise<void> {
	await execFileAsync('pg_restore', ['--list', filepath], { timeout: timeoutMs });
}

export async function loadMetadata(dir: string): Promise<BackupMetadata> {
	const empty: BackupMetadata = { lastRun: null, history: [] };
	try {
		const raw = await readFile(join(dir, METADATA_FILE), 'utf-8');
		return JSON.parse(raw) as BackupMetadata;
	} catch (err) {
		// First run: the file simply does not exist yet — empty metadata is the
		// correct, expected answer, so stay silent (no alarm).
		if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return empty;
		// P0-7: a corrupt/unreadable metadata file used to be swallowed silently,
		// so a broken file read as "no backups ever" — masking the backup history
		// and skewing retention. Surface it instead of resetting in the dark.
		logger.warn('Backup metadata unreadable, treating as empty', { dir, error: err });
		getErrorTracker().captureMessage('Backup metadata unreadable', {
			level: 'warning',
			transaction: 'backup.loadMetadata',
		});
		return empty;
	}
}

async function saveMetadata(dir: string, meta: BackupMetadata): Promise<void> {
	// F-22-008: atomic write — `writeFile` is not atomic; a SIGKILL/OOM
	// mid-write leaves a truncated JSON which `loadMetadata` silently
	// falls back to an empty history, hiding the entire backup audit-
	// trail from the operator dashboard. Write to a tmp file with a
	// pid-scoped suffix (so concurrent saves don't collide), then atomic
	// rename(2) which is guaranteed atomic on POSIX same-filesystem.
	const target = join(dir, METADATA_FILE);
	const tmp = `${target}.tmp.${process.pid}`;
	await writeFile(tmp, JSON.stringify(meta, null, 2), 'utf-8');
	await rename(tmp, target);
}

function formatTimestamp(): string {
	const now = new Date();
	return now.toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
}

/**
 * Runs pg_dump to create a compressed custom-format database backup.
 * Returns the filename on success.
 */
export async function runDatabaseBackup(opts?: {
	/** Override the backup directory (tests inject a temp dir). Defaults to config. */
	dir?: string;
	/** Override the source DB URL (tests target the test DB). Defaults to config. */
	databaseUrl?: string;
}): Promise<BackupRecord> {
	const dir = await ensureBackupDir(opts?.dir);
	const databaseUrl = opts?.databaseUrl ?? config.databaseUrl;
	const ts = formatTimestamp();
	const filename = `orimora-db-${ts}.dump`;
	const filepath = join(dir, filename);

	// F-22-004: never pass the password as a CLI argument.
	// /proc/<pid>/cmdline and `ps -ef` would expose it to any other
	// process running as the same user during the (possibly multi-minute)
	// pg_dump. We strip the password from the URL and inject it via the
	// PGPASSWORD env var which libpq reads directly without ever surfacing
	// it to the process command line.
	let sanitisedUrl: string;
	let pgPassword: string | undefined;
	try {
		const parsed = new URL(databaseUrl);
		pgPassword = parsed.password || undefined;
		parsed.password = '';
		sanitisedUrl = parsed.toString();
	} catch {
		sanitisedUrl = databaseUrl;
	}

	try {
		await execFileAsync('pg_dump', ['--format=custom', `--file=${filepath}`, sanitisedUrl], {
			// F-22-009: 5min hardcoded was too short for DBs > 5GB.
			// Operator can raise via BACKUP_PG_DUMP_TIMEOUT_MS.
			timeout: config.backup.pgDumpTimeoutMs,
			env: pgPassword ? { ...process.env, PGPASSWORD: pgPassword } : process.env,
		});

		// DR-2: only a dump that pg_restore can actually read counts as a success.
		await verifyDumpReadable(filepath, config.backup.pgDumpTimeoutMs);

		const stats = await stat(filepath);
		const record: BackupRecord = {
			filename,
			type: 'db',
			sizeBytes: stats.size,
			createdAt: new Date(),
		};

		const meta = await loadMetadata(dir);
		meta.lastRun = new Date().toISOString();
		meta.history.unshift({
			...record,
			createdAt: record.createdAt.toISOString(),
			success: true,
		});
		if (meta.history.length > 100) meta.history = meta.history.slice(0, 100);
		await saveMetadata(dir, meta);

		logger.info('Database backup completed', { filename, sizeBytes: stats.size });
		return record;
	} catch (err) {
		logger.error('Database backup failed', { error: err });

		// DR-6: a failed or unverifiable dump must not linger. An aborted pg_dump
		// (timeout/OOM) leaves a partial file on disk; if kept it would occupy a
		// retention slot and could be mistaken for the newest good backup. Remove
		// it best-effort — a missing file here is fine (force).
		await rm(filepath, { force: true }).catch((rmErr) => {
			logger.warn('Failed to remove partial backup file', { filepath, error: rmErr });
		});

		const meta = await loadMetadata(dir);
		meta.lastRun = new Date().toISOString();
		meta.history.unshift({
			filename,
			type: 'db',
			sizeBytes: 0,
			createdAt: new Date().toISOString(),
			success: false,
		});
		await saveMetadata(dir, meta);

		throw err;
	}
}

/**
 * Exports all collections for all teams as Markdown ZIPs.
 */
export async function runMarkdownExport(opts?: {
	/** Override the backup directory (tests inject a temp dir). Defaults to config. */
	dir?: string;
}): Promise<BackupRecord> {
	const dir = await ensureBackupDir(opts?.dir);
	const ts = formatTimestamp();
	const mdDir = join(dir, `markdown-export-${ts}`);
	await mkdir(mdDir, { recursive: true });

	const db = getDb();
	const allCollections = await db
		.select({ id: collections.id, teamId: collections.teamId, name: collections.name })
		.from(collections);

	// F-22-010: parallelise with a concurrency cap to avoid saturating the DB
	// connection pool or memory. Sequential was ~500ms×N per collection.
	const limit = pLimit(5);

	// DR-11: distinguish a failed collection from a legitimately empty one. A bare
	// size (0) conflates both, which is exactly how the old code reported a fully
	// failed export as `success: true`. Carry an explicit `ok` flag so the run's
	// health reflects whether every collection actually made it into the archive.
	const results = await Promise.all(
		allCollections.map((col) =>
			limit(async (): Promise<{ size: number; ok: boolean }> => {
				try {
					// System-actor bypasses per-collection ACL via `isSystemAdmin: true`
					// (see `assertResourceAccess` short-circuit). The backup worker
					// MUST see every collection regardless of which user/group has
					// read permission — DR-completeness is the requirement.
					const result = await buildCollectionMarkdownZip(
						db,
						makeSystemActor(col.teamId),
						col.id
					);
					// Defense-in-depth: result.filename is derived from a sanitised
					// collection title via safeFilename(), but a future bug there
					// could let a `../foo.zip`-style filename escape mdDir. Skip on
					// containment failure so a single bad title can't poison the
					// whole backup directory.
					const outPath = safeResolveInside(mdDir, result.filename);
					if (!outPath) {
						logger.warn('Markdown export: filename escapes export dir, skipping', {
							collectionId: col.id,
							filename: result.filename,
						});
						return { size: 0, ok: false };
					}
					await writeFile(outPath, result.body);
					return { size: result.body.length, ok: true };
				} catch (err) {
					logger.warn('Markdown export failed for collection', {
						collectionId: col.id,
						error: err,
					});
					return { size: 0, ok: false };
				}
			})
		)
	);

	const totalSize = results.reduce((sum, r) => sum + r.size, 0);
	const failedCount = results.filter((r) => !r.ok).length;
	// DR-11: a run with ≥1 failed collection is not a clean success. Recording
	// `success: false` surfaces it in the backup status (`lastRun`) and excludes a
	// degraded export from `recentBackups`, instead of silently reporting green.
	const success = failedCount === 0;

	const record: BackupRecord = {
		filename: `markdown-export-${ts}`,
		type: 'markdown',
		sizeBytes: totalSize,
		createdAt: new Date(),
	};

	const meta = await loadMetadata(dir);
	meta.history.unshift({
		...record,
		createdAt: record.createdAt.toISOString(),
		success,
	});
	if (meta.history.length > 100) meta.history = meta.history.slice(0, 100);
	await saveMetadata(dir, meta);

	if (success) {
		logger.info('Markdown export completed', {
			filename: record.filename,
			collections: allCollections.length,
			totalSize,
		});
	} else {
		// DR-11: loud, not silent — a partial/total export failure is an operator
		// signal, not an info line.
		logger.error('Markdown export degraded — some collections failed', {
			filename: record.filename,
			collections: allCollections.length,
			failedCollections: failedCount,
			totalSize,
		});
	}
	return record;
}

/**
 * DR-3: backs up the uploaded-file tree (attachments/avatars/logos) as a single
 * `uploads-<ts>.tar.gz` artifact, so the blobs are captured in the SAME run as
 * the DB dump — restoring the DB without them leaves rows pointing at files that
 * no longer exist. A single archive (vs a directory mirror) is what later lets
 * DR-8 age-encrypt and the download-button serve one stream.
 *
 * Uploads live on local disk only (no object-storage backend); the default tree
 * is `<cwd>/uploads`. `tar` streams to disk, so a multi-GB tree won't blow the
 * heap the way an in-memory zip would.
 */
export async function runUploadsBackup(opts?: {
	/** Override the backup directory (tests inject a temp dir). Defaults to config. */
	dir?: string;
	/** Override the uploads tree (tests inject a temp dir). Defaults to <cwd>/uploads. */
	uploadsDir?: string;
}): Promise<BackupRecord | null> {
	const dir = await ensureBackupDir(opts?.dir);
	let uploadsDir = opts?.uploadsDir ?? join(process.cwd(), 'uploads');
	// Temp tree to clean up after a `replicate`-mode S3 download.
	let cleanupTmp: string | null = null;

	// S3 backend: the uploads live in the bucket, not on local disk. The
	// `uploads_backup_mode` admin setting decides what happens (see
	// backup-uploads-mode.ts). An explicit `uploadsDir` (tests) bypasses this.
	if (!opts?.uploadsDir && config.storage.driver === 's3') {
		const mode = await getUploadsBackupMode(getDb());
		if (mode === 'provider') {
			// Don't write an empty/misleading archive (A3-H-23): skip and say so.
			logger.info(
				'Uploads backup skipped — S3 provider-managed (back up the bucket via its versioning/replication)'
			);
			return null;
		}
		// replicate: download the whole bucket into a temp tree, then tar that
		// through the normal encrypt + off-site pipeline. Heavy (per-run egress).
		const tmp = await mkdtemp(join(tmpdir(), 'orimora-uploads-'));
		cleanupTmp = tmp;
		uploadsDir = join(tmp, 'uploads');
		const storage = getStorage();
		const keys = await storage.list('');
		for (const key of keys) {
			const dest = safeResolveInside(uploadsDir, key);
			if (!dest) continue;
			await mkdir(dirname(dest), { recursive: true });
			await writeFile(dest, await storage.get(key));
		}
		logger.info('Uploads backup: replicated S3 bucket to temp tree', { keyCount: keys.length });
	}

	// Guarantee the tree exists so `tar` has something to archive even before the
	// first upload (the Docker image pre-creates it; a dev box may not).
	await mkdir(uploadsDir, { recursive: true });

	const ts = formatTimestamp();
	const filename = `uploads-${ts}.tar.gz`;
	const filepath = join(dir, filename);

	try {
		// `-C <parent> <base>` stores paths relative to the uploads parent, so the
		// archive unpacks back to `uploads/...` regardless of absolute location.
		await execFileAsync(
			'tar',
			['-czf', filepath, '-C', dirname(uploadsDir), basename(uploadsDir)],
			{ timeout: config.backup.pgDumpTimeoutMs }
		);

		const stats = await stat(filepath);
		const record: BackupRecord = {
			filename,
			type: 'uploads',
			sizeBytes: stats.size,
			createdAt: new Date(),
		};

		const meta = await loadMetadata(dir);
		meta.lastRun = new Date().toISOString();
		meta.history.unshift({
			...record,
			createdAt: record.createdAt.toISOString(),
			success: true,
		});
		if (meta.history.length > 100) meta.history = meta.history.slice(0, 100);
		await saveMetadata(dir, meta);

		logger.info('Uploads backup completed', { filename, sizeBytes: stats.size });
		return record;
	} catch (err) {
		logger.error('Uploads backup failed', { error: err });

		// Mirror DR-6: don't leave a partial archive occupying a retention slot.
		await rm(filepath, { force: true }).catch((rmErr) => {
			logger.warn('Failed to remove partial uploads archive', { filepath, error: rmErr });
		});

		const meta = await loadMetadata(dir);
		meta.lastRun = new Date().toISOString();
		meta.history.unshift({
			filename,
			type: 'uploads',
			sizeBytes: 0,
			createdAt: new Date().toISOString(),
			success: false,
		});
		await saveMetadata(dir, meta);

		throw err;
	} finally {
		if (cleanupTmp) {
			await rm(cleanupTmp, { recursive: true, force: true }).catch((rmErr) => {
				logger.warn('Failed to remove temp uploads tree', {
					dir: cleanupTmp,
					error: rmErr,
				});
			});
		}
	}
}

/**
 * Rotates old backups, keeping only the configured number of daily and weekly backups.
 */
export async function rotateBackups(opts?: {
	dir?: string;
	retentionDaily?: number;
	retentionWeekly?: number;
	retentionPreMigration?: number;
}): Promise<number> {
	const dir = opts?.dir ?? config.backup.path;
	const retentionDaily = opts?.retentionDaily ?? config.backup.retentionDaily;
	const retentionWeekly = opts?.retentionWeekly ?? config.backup.retentionWeekly;
	const retentionPreMigration =
		opts?.retentionPreMigration ?? config.backup.retentionPreMigration;

	let files: string[];
	try {
		files = await readdir(dir);
	} catch {
		return 0;
	}

	const dbDumps = files
		.filter((f) => f.startsWith('orimora-db-') && f.endsWith('.dump'))
		.sort()
		.reverse();

	const mdDirs = files
		.filter((f) => f.startsWith('markdown-export-'))
		.sort()
		.reverse();

	// A3-H-22: uploads/blob archives are produced in the SAME run as the DB dump
	// (DR-3) but were never pruned — only DB dumps + markdown exports were. Left
	// alone, `uploads-*.tar.gz` grows unbounded until the backup volume fills and
	// the next dump (or the DB itself) fails. Rotate them on the same daily+weekly
	// retention as the DB dumps they ship alongside.
	const uploadsArchives = files
		.filter((f) => f.startsWith('uploads-') && f.endsWith('.tar.gz'))
		.sort()
		.reverse();

	// A3-M-33: pre-migration snapshots (DR-9, `pre-migration-<ts>.dump`) were
	// deliberately excluded from rotation so a bad migration always had a
	// just-before snapshot — but with NO bound they grow one-per-deploy forever
	// and fill the volume. Keep the newest N, prune older.
	const preMigrationSnapshots = files
		.filter((f) => f.startsWith('pre-migration-') && f.endsWith('.dump'))
		.sort()
		.reverse();

	const totalKeep = retentionDaily + retentionWeekly;
	let removed = 0;

	for (const old of dbDumps.slice(totalKeep)) {
		try {
			await unlink(join(dir, old));
			removed++;
		} catch (err) {
			logger.warn('Failed to remove old backup', { file: old, error: err });
		}
	}

	for (const old of uploadsArchives.slice(totalKeep)) {
		try {
			await unlink(join(dir, old));
			removed++;
		} catch (err) {
			logger.warn('Failed to remove old uploads backup', { file: old, error: err });
		}
	}

	// A3-M-33: bound the pre-migration snapshot pile (keep the newest N).
	for (const old of preMigrationSnapshots.slice(Math.max(0, retentionPreMigration))) {
		try {
			await unlink(join(dir, old));
			removed++;
		} catch (err) {
			logger.warn('Failed to remove old pre-migration snapshot', { file: old, error: err });
		}
	}

	for (const old of mdDirs.slice(retentionWeekly)) {
		try {
			const dirPath = join(dir, old);
			const entries = await readdir(dirPath);
			for (const entry of entries) {
				await unlink(join(dirPath, entry));
			}
			const { rmdir } = await import('node:fs/promises');
			await rmdir(dirPath);
			removed++;
		} catch (err) {
			logger.warn('Failed to remove old markdown export', { dir: old, error: err });
		}
	}

	if (removed > 0) {
		logger.info('Backup rotation completed', { removed });
	}
	return removed;
}

/** Freshness window: 2× the daily cadence, so a single missed run is tolerated
 * but a genuinely stalled backup (well past the 24h RPO target) goes unhealthy. */
const STALE_MS = 48 * 60 * 60 * 1000;

export interface BackupHealthInput {
	enabled: boolean;
	/** Timestamp (ms) of the most recent successful DB dump, or null. */
	latestDbAt: number | null;
	/**
	 * A3-H-23: timestamp (ms) of the most recent successful uploads/blob archive,
	 * or null. Judged on its OWN freshness so a silently-failing blob backup
	 * (which leaves attachment rows dangling on restore — DR-3) can no longer hide
	 * behind a green DB dump.
	 */
	latestUploadsAt: number | null;
	offsiteConfigured: boolean;
	lastEgressAt: number | null;
	lastEgressOffsite: EgressStatus | null;
	/** Whether the backup-encryption public key is set. `null` = unknown → skip the check. */
	encryptionConfigured: boolean | null;
	nowMs: number;
	staleMs: number;
}

/**
 * DR-5: pure, testable health evaluation. Distinct from the old "any backup
 * younger than 48h" check:
 *   - disabled is NOT healthy — it's a visible warning, never green;
 *   - the DB dump's freshness is judged on its OWN type (a weekly markdown
 *     export must not mask failing daily DB dumps);
 *   - off-site freshness/failure and "off-site enabled but unencrypted" feed in.
 */
export function evaluateBackupHealth(i: BackupHealthInput): {
	healthOk: boolean;
	healthMessage: string;
} {
	if (!i.enabled) {
		return { healthOk: false, healthMessage: 'Backups are disabled' };
	}

	const problems: string[] = [];

	if (i.latestDbAt === null) {
		problems.push('No database backup yet — run one or wait for the scheduled job');
	} else if (i.nowMs - i.latestDbAt >= i.staleMs) {
		problems.push('Database backup is stale (older than the freshness window)');
	}

	// A3-H-23: the uploads/blob archive ships in the same run as the DB dump, so
	// judge its freshness independently — a missing or stale one means attachments
	// are not being captured even though the DB dump looks fine.
	if (i.latestUploadsAt === null) {
		problems.push('No uploads/blob backup yet — attachments are not being captured (DR-3)');
	} else if (i.nowMs - i.latestUploadsAt >= i.staleMs) {
		problems.push('Uploads/blob backup is stale (older than the freshness window)');
	}

	if (i.offsiteConfigured) {
		if (i.encryptionConfigured === false) {
			problems.push(
				'Off-site is enabled but encryption is not configured — set up a key (no plaintext should leave the host)'
			);
		}
		if (i.lastEgressAt === null || i.lastEgressOffsite === null) {
			problems.push('Off-site is configured but no replication has run yet');
		} else if (i.lastEgressOffsite === 'failed') {
			problems.push('Last off-site replication failed');
		} else if (i.lastEgressOffsite === 'ok' && i.nowMs - i.lastEgressAt >= i.staleMs) {
			problems.push('Off-site copy is stale');
		}
	}

	if (problems.length > 0) {
		return { healthOk: false, healthMessage: problems.join('; ') };
	}
	return {
		healthOk: true,
		healthMessage: i.offsiteConfigured
			? 'Database backup is fresh and the off-site copy is up to date'
			: 'Database backup is fresh',
	};
}

/**
 * Gets the current backup status including health check. Pass
 * `encryptionConfigured` (callers with a DB handle) to also flag an off-site
 * target running without encryption.
 */
export async function getBackupStatus(opts?: {
	encryptionConfigured?: boolean;
	/** Override: off-site configured via UI/env (callers with a DB handle compute this). */
	offsiteConfigured?: boolean;
}): Promise<BackupStatus> {
	const dir = config.backup.path;
	const meta = await loadMetadata(dir);

	const recentBackups: BackupRecord[] = meta.history
		.filter((h) => h.success)
		.slice(0, 20)
		.map((h) => ({
			filename: h.filename,
			type: h.type,
			sizeBytes: h.sizeBytes,
			createdAt: new Date(h.createdAt),
		}));

	const lastBackup = recentBackups[0] ?? null;
	const latestDb = recentBackups.find((b) => b.type === 'db') ?? null;
	const latestUploads = recentBackups.find((b) => b.type === 'uploads') ?? null;
	const lastHistory = meta.history[0] ?? null;
	const lastRun = lastHistory
		? { at: lastHistory.createdAt, type: lastHistory.type, success: lastHistory.success }
		: null;
	const offsiteConfigured =
		opts?.offsiteConfigured ?? Boolean(config.backup.rcloneRemote || config.backup.postHook);

	const { healthOk, healthMessage } = evaluateBackupHealth({
		enabled: config.backup.enabled,
		latestDbAt: latestDb ? latestDb.createdAt.getTime() : null,
		latestUploadsAt: latestUploads ? latestUploads.createdAt.getTime() : null,
		offsiteConfigured,
		lastEgressAt: meta.lastEgress ? new Date(meta.lastEgress.at).getTime() : null,
		lastEgressOffsite: meta.lastEgress ? meta.lastEgress.offsite : null,
		encryptionConfigured: opts?.encryptionConfigured ?? null,
		nowMs: Date.now(),
		staleMs: STALE_MS,
	});

	return {
		enabled: config.backup.enabled,
		backupPath: dir,
		schedule: config.backup.schedule,
		lastBackup,
		recentBackups,
		healthOk,
		healthMessage,
		lastRun,
		offsiteConfigured,
		lastEgress: meta.lastEgress ?? null,
	};
}

// ─── Off-site egress (DR-4 + DR-8) ────────────────────────────────────────────

function asError(e: unknown): Error {
	return e instanceof Error ? e : new Error(String(e));
}

/** DR-4: copy one artifact to an rclone remote (S3-free: SFTP/B2/WebDAV/local/…).
 * `extraEnv` carries per-destination `RCLONE_CONFIG_OFFSITE_*` for UI-configured
 * targets (DR-15); omitted for the env/ambient-config path. */
async function replicateOffsite(
	filePath: string,
	remote: string,
	extraEnv?: Record<string, string>
): Promise<void> {
	// `rclone copy <file> <remote>` places the file (by name) into the remote dir.
	// `--log-level ERROR` keeps the harmless "config not found" NOTICE out of logs.
	await execFileAsync('rclone', ['copy', filePath, remote, '--log-level', 'ERROR'], {
		timeout: config.backup.pgDumpTimeoutMs,
		env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
	});
}

/** DR-4: advanced escape hatch — run an operator command with the artifact path. */
async function runPostHook(filePath: string, hook: string): Promise<void> {
	await execFileAsync(hook, [filePath], { timeout: config.backup.pgDumpTimeoutMs });
}

export interface EgressOutcome {
	encrypted: boolean;
	offsite: EgressStatus;
	hook: EgressStatus;
	error?: Error;
}

/**
 * DR-4 + DR-8: push one verified artifact off-host. Everything that leaves the
 * host is age-encrypted to the configured public key first (egress-only — the
 * local copy stays plaintext); the transient `.age` is removed afterwards so the
 * off-site holds the only encrypted copy and local retention/rotation is
 * unaffected. No remote AND no hook → nothing to do.
 *
 * `opts` overrides exist for tests (config is read once at import).
 */
export async function egressArtifact(
	filePath: string,
	opts?: {
		remote?: string;
		rcloneEnv?: Record<string, string>;
		hook?: string;
		publicKey?: string | null;
	}
): Promise<EgressOutcome> {
	let remote: string;
	let rcloneEnv: Record<string, string> | undefined;
	if (opts?.remote !== undefined) {
		remote = opts.remote;
		rcloneEnv = opts.rcloneEnv;
	} else {
		const resolved = await resolveOffsite(getDb());
		remote = resolved?.remote ?? '';
		rcloneEnv = resolved?.env;
	}
	const hook = opts?.hook ?? config.backup.postHook;
	if (!remote && !hook) {
		return { encrypted: false, offsite: 'skipped', hook: 'skipped' };
	}

	const publicKey =
		opts?.publicKey !== undefined ? opts.publicKey : await getBackupPublicKey(getDb());

	if (!publicKey) {
		// A3-H-18: FAIL-CLOSED. The artifact is a full DB dump / uploads archive of
		// personal data. Without a recipient age key we cannot encrypt it, and
		// shipping it plaintext off-host (rclone remote or post-hook) would egress
		// PII in the clear. Refuse the egress entirely and surface it as a failed
		// off-site state so the operator is alerted; the local plaintext copy is
		// untouched. We deliberately do NOT throw — a missing key is a
		// configuration problem that BullMQ retries cannot fix, so retrying would
		// only spam without ever shipping anything.
		logger.error(
			'Backup egress BLOCKED — no backup encryption key configured; refusing to ship plaintext off-host (fail-closed)',
			{ filePath, remoteConfigured: Boolean(remote), hookConfigured: Boolean(hook) }
		);
		return {
			encrypted: false,
			offsite: remote ? 'failed' : 'skipped',
			hook: hook ? 'failed' : 'skipped',
		};
	}

	let egressPath = filePath;
	let tmpEnc: string | null = null;
	const encrypted = true;
	tmpEnc = await encryptFileToAge(filePath, publicKey);
	egressPath = tmpEnc;

	let offsite: EgressStatus = remote ? 'ok' : 'skipped';
	let hookStatus: EgressStatus = hook ? 'ok' : 'skipped';
	let firstErr: Error | undefined;

	try {
		if (remote) {
			try {
				await replicateOffsite(egressPath, remote, rcloneEnv);
			} catch (e) {
				offsite = 'failed';
				// A3-M-29: rclone stderr can echo the remote/credentials — scrub
				// before logging (the logger does not redact) and carry only the
				// scrubbed message on the propagated error.
				const scrubbed = scrubRcloneError(e);
				firstErr ??= new Error(scrubbed);
				logger.error('Off-site replication failed', { rcloneError: scrubbed });
			}
		}
		if (hook) {
			try {
				await runPostHook(egressPath, hook);
			} catch (e) {
				hookStatus = 'failed';
				firstErr ??= asError(e);
				logger.error('Backup post-hook failed', { error: e });
			}
		}
	} finally {
		if (tmpEnc) await rm(tmpEnc, { force: true }).catch(() => {});
	}

	return { encrypted, offsite, hook: hookStatus, error: firstErr };
}

async function recordLastEgress(dir: string, egress: BackupMetadata['lastEgress']): Promise<void> {
	const meta = await loadMetadata(dir);
	meta.lastEgress = egress;
	await saveMetadata(dir, meta);
}

/**
 * Full backup run: DB dump + rotation. Markdown export only on weekly runs (day 0 = Sunday).
 */
export async function runScheduledBackup(): Promise<void> {
	logger.info('Scheduled backup starting');

	// F-22-003: collect errors but DON'T swallow them. The BullMQ worker
	// (queues/index.ts → _backupWorker) wraps this call; if we never
	// throw, the queue's `attempts: 3` + exponential-backoff retry config
	// is dead code. We log each phase individually for operator-friendly
	// daily-summary AND re-throw at the end so a transient flake
	// triggers BullMQ's self-healing retry instead of waiting 24h for
	// the next cron tick.
	const dir = config.backup.path;
	const artifacts: string[] = [];

	let dbBackupErr: Error | null = null;
	try {
		const rec = await runDatabaseBackup();
		artifacts.push(join(dir, rec.filename));
	} catch (err) {
		dbBackupErr = asError(err);
		logger.error('Scheduled DB backup failed', { error: err });
	}

	// DR-3: blobs in the SAME run as the DB dump — a DB restore without them
	// leaves attachment rows dangling. Failure is retry-worthy like the DB dump.
	let uploadsBackupErr: Error | null = null;
	try {
		const rec = await runUploadsBackup();
		// null = deliberately skipped (S3 provider-managed) — no artifact to egress.
		if (rec) artifacts.push(join(dir, rec.filename));
	} catch (err) {
		uploadsBackupErr = asError(err);
		logger.error('Scheduled uploads backup failed', { error: err });
	}

	const isWeekly = new Date().getDay() === 0;
	if (isWeekly) {
		try {
			await runMarkdownExport();
		} catch (err) {
			logger.error('Scheduled Markdown export failed', { error: err });
		}
	}

	// DR-4/DR-8: push the verified artifacts off-host (age-encrypted). Only the
	// DB dump + uploads archive are egressed — the markdown export is a local
	// convenience copy, not a restore source.
	let egressErr: Error | null = null;
	const offsite = await resolveOffsite(getDb());
	if (artifacts.length > 0 && (offsite || config.backup.postHook)) {
		const outcomes: EgressOutcome[] = [];
		for (const artifact of artifacts) {
			try {
				outcomes.push(
					await egressArtifact(artifact, {
						remote: offsite?.remote ?? '',
						rcloneEnv: offsite?.env,
					})
				);
			} catch (err) {
				egressErr ??= asError(err);
				logger.error('Backup egress failed', { artifact, error: err });
			}
		}
		if (outcomes.length > 0) {
			// Aggregate: a status is 'ok' only if it was 'ok' for every artifact;
			// 'failed' if any failed; else 'skipped'.
			const agg = (pick: (o: EgressOutcome) => EgressStatus): EgressStatus =>
				outcomes.some((o) => pick(o) === 'failed')
					? 'failed'
					: outcomes.every((o) => pick(o) === 'ok')
						? 'ok'
						: 'skipped';
			await recordLastEgress(dir, {
				at: new Date().toISOString(),
				encrypted: outcomes.every((o) => o.encrypted),
				offsite: agg((o) => o.offsite),
				hook: agg((o) => o.hook),
			});
			egressErr ??= outcomes.find((o) => o.error)?.error ?? null;
		}
	}

	try {
		await rotateBackups();
	} catch (err) {
		logger.error('Backup rotation failed', { error: err });
	}

	// Re-throw a critical failure so BullMQ's retry takes effect. DB dump takes
	// precedence (it's the foundation), then uploads (DR-3), then off-site egress
	// (DR-4). Markdown export and rotation are best-effort — logged only.
	if (dbBackupErr) throw dbBackupErr;
	if (uploadsBackupErr) throw uploadsBackupErr;
	if (egressErr) throw egressErr;

	logger.info('Scheduled backup completed');
}
