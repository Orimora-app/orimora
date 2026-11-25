import { and, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	folderConnections,
	gitMirrorDeliveries,
	documents,
	type FolderConnectionGitMirrorConfig,
} from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { encrypt, decrypt } from '#lib/server/crypto.ts';
import { logger } from '#lib/server/logger.ts';
import { assertResourceAccess, AccessDeniedError, type ServiceActor } from './access-control';
import { auditBestEffort } from './audit';
import {
	syncToGitMirror,
	validateGitRepoUrl,
	collectLocalImageSrcs,
	slugifyDoc,
	scrubCredentials,
	scrubGitError,
	ATTACHMENT_PREFIX,
	type MirrorDocument,
} from './git-mirror-core';

/**
 * Git-mirror folder connections (design-git-mirror-connection.md): Orimora PUSHES
 * a collection's published documents to a Git repo. Built on the transport-neutral
 * `git-mirror-core` (no publishing-channels coupling). Same two-level auth as folder
 * shares — `collection.share` + `write` on the collection (egress of folder content).
 * The repo config + PAT live AES-256-GCM-encrypted in `folder_connections.config_encrypted`.
 */

const GATE = { capability: 'collection.share' as const };
const SECRET_KEY = config.gitMirrorEncryptionKey;
const DEFAULT_COMMIT_TEMPLATE = '${event}: ${doc.title}';

export interface CreateGitMirrorInput {
	collectionId: string;
	repoUrl: string;
	branch?: string;
	pathPrefix?: string;
	commitMessageTemplate?: string;
	/** HTTPS Personal Access Token — stored encrypted, never returned. */
	token: string;
}

export interface GitMirrorConnectionRow {
	id: string;
	collectionId: string;
	repoUrl: string;
	branch: string;
	pathPrefix: string;
	enabled: boolean;
	lastSyncedAt: Date | null;
	lastErrorAt: Date | null;
	lastErrorMessage: string | null;
	createdAt: Date;
}

/**
 * Creates a git-mirror connection: validates the repo URL (SSRF/allow-list),
 * encrypts the config (incl. PAT), and records the folder_connections row. Never
 * returns the token. Two-level auth on the collection.
 */
export async function createGitMirrorConnection(
	db: DbOrTx,
	actor: ServiceActor,
	input: CreateGitMirrorInput
): Promise<GitMirrorConnectionRow> {
	await assertResourceAccess(
		db,
		actor,
		{ kind: 'collection', id: input.collectionId },
		'write',
		GATE
	);

	const cfg: FolderConnectionGitMirrorConfig = {
		repoUrl: input.repoUrl,
		branch: input.branch?.trim() || 'main',
		pathPrefix: input.pathPrefix?.trim() ?? '',
		commitMessageTemplate: input.commitMessageTemplate?.trim() || DEFAULT_COMMIT_TEMPLATE,
		httpsToken: input.token,
	};

	// SSRF/allow-list check at save time (re-checked at sync time, defense in depth).
	await validateGitRepoUrl(cfg.repoUrl);

	const [row] = await db
		.insert(folderConnections)
		.values({
			teamId: actor.teamId,
			collectionId: input.collectionId,
			serviceType: 'git_mirror',
			apiKeyId: null,
			configEncrypted: encrypt(JSON.stringify(cfg), SECRET_KEY),
			createdById: actor.userId,
		})
		.returning({
			id: folderConnections.id,
			collectionId: folderConnections.collectionId,
			enabled: folderConnections.enabled,
			lastSyncedAt: folderConnections.lastSyncedAt,
			lastErrorAt: folderConnections.lastErrorAt,
			lastErrorMessage: folderConnections.lastErrorMessage,
			createdAt: folderConnections.createdAt,
		});

	await auditBestEffort(db, {
		teamId: actor.teamId,
		actorId: actor.userId,
		action: 'folder_connection.create',
		resourceType: 'collection',
		resourceId: input.collectionId,
		// repoUrl is non-sensitive (the PAT is NOT in metadata).
		metadata: { connectionId: row!.id, serviceType: 'git_mirror', repoUrl: cfg.repoUrl },
	});

	return { ...row!, repoUrl: cfg.repoUrl, branch: cfg.branch, pathPrefix: cfg.pathPrefix };
}

/** Git-mirror connections of a collection (no secret) — for the manage UI. */
export async function listGitMirrorConnections(
	db: DbOrTx,
	actor: ServiceActor,
	collectionId: string
): Promise<GitMirrorConnectionRow[]> {
	await assertResourceAccess(db, actor, { kind: 'collection', id: collectionId }, 'write', GATE);
	const rows = await db
		.select()
		.from(folderConnections)
		.where(
			and(
				eq(folderConnections.teamId, actor.teamId),
				eq(folderConnections.collectionId, collectionId),
				eq(folderConnections.serviceType, 'git_mirror')
			)
		);
	return rows.map(rowToApi);
}

function rowToApi(row: typeof folderConnections.$inferSelect): GitMirrorConnectionRow {
	const cfg = decryptConfig(row.configEncrypted);
	return {
		id: row.id,
		collectionId: row.collectionId,
		repoUrl: cfg?.repoUrl ?? '',
		branch: cfg?.branch ?? '',
		pathPrefix: cfg?.pathPrefix ?? '',
		enabled: row.enabled,
		lastSyncedAt: row.lastSyncedAt,
		lastErrorAt: row.lastErrorAt,
		lastErrorMessage: row.lastErrorMessage,
		createdAt: row.createdAt,
	};
}

function decryptConfig(encrypted: string | null): FolderConnectionGitMirrorConfig | null {
	if (!encrypted) return null;
	try {
		return JSON.parse(decrypt(encrypted, SECRET_KEY)) as FolderConnectionGitMirrorConfig;
	} catch (err) {
		logger.error('git-mirror: failed to decrypt connection config', { error: err });
		return null;
	}
}

/** Enabled git-mirror connection ids for a collection (system trigger — no auth). */
export async function listGitMirrorConnectionIdsForCollection(
	db: DbOrTx,
	teamId: string,
	collectionId: string
): Promise<string[]> {
	const rows = await db
		.select({ id: folderConnections.id })
		.from(folderConnections)
		.where(
			and(
				eq(folderConnections.teamId, teamId),
				eq(folderConnections.collectionId, collectionId),
				eq(folderConnections.serviceType, 'git_mirror'),
				eq(folderConnections.enabled, true)
			)
		);
	return rows.map((r) => r.id);
}

/**
 * Manual resync request (user-triggered). Two-level auth on the connection's
 * collection, then enqueues an immediate full resync. Audited.
 */
export async function requestGitMirrorResync(
	db: DbOrTx,
	actor: ServiceActor,
	connectionId: string
): Promise<void> {
	const [conn] = await db
		.select({ id: folderConnections.id, collectionId: folderConnections.collectionId })
		.from(folderConnections)
		.where(
			and(
				eq(folderConnections.id, connectionId),
				eq(folderConnections.teamId, actor.teamId),
				eq(folderConnections.serviceType, 'git_mirror')
			)
		)
		.limit(1);
	if (!conn) throw new AccessDeniedError('NOT_FOUND', { kind: 'collection', id: connectionId });

	await assertResourceAccess(
		db,
		actor,
		{ kind: 'collection', id: conn.collectionId },
		'write',
		GATE
	);

	const { queueFolderGitMirror } = await import('#lib/server/queues/index.ts');
	await queueFolderGitMirror(
		{ connectionId: conn.id, teamId: actor.teamId, trigger: 'manual', fullResync: true },
		{ immediate: true }
	);

	await auditBestEffort(db, {
		teamId: actor.teamId,
		actorId: actor.userId,
		action: 'folder_connection.sync',
		resourceType: 'collection',
		resourceId: conn.collectionId,
		metadata: { connectionId: conn.id },
	});
}

// ── Sync (worker side) ──────────────────────────────────────────────────────

export interface FolderGitMirrorJob {
	connectionId: string;
	teamId: string;
	trigger: string;
	fullResync: boolean;
}

/** Published, non-archived/deleted documents of the collection, ready to mirror. */
async function fetchCollectionPublishedDocs(
	db: DbOrTx,
	teamId: string,
	collectionId: string
): Promise<MirrorDocument[]> {
	const { tiptapJsonToMarkdown } = await import('#lib/utils/markdown.ts');
	const rows = await db
		.select({ id: documents.id, title: documents.title, content: documents.content })
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				eq(documents.collectionId, collectionId),
				isNotNull(documents.publishedAt),
				isNull(documents.archivedAt),
				isNull(documents.deletedAt)
			)
		);

	return rows.map((r) => ({
		id: r.id,
		title: r.title,
		slug: slugifyDoc(r.title, r.id),
		content: r.content
			? tiptapJsonToMarkdown(r.content as never, {
					resolveSrc: (src) =>
						src.startsWith(ATTACHMENT_PREFIX)
							? `./assets/${src.split('/').pop()}`
							: src,
				})
			: '',
		imageSrcs: r.content ? collectLocalImageSrcs(r.content) : [],
		deletedAt: null,
	}));
}

/**
 * Executes a git-mirror sync for a folder connection (called by the worker).
 * Loads + decrypts the config at sync time (no secret in the Redis job), syncs the
 * collection's published docs via the neutral core, records a git_mirror_deliveries
 * row + last_synced/last_error, and runs auto-pause on failure. Throws so BullMQ retries.
 */
export async function executeFolderGitMirrorSync(
	db: DbOrTx,
	job: FolderGitMirrorJob
): Promise<void> {
	const [conn] = await db
		.select()
		.from(folderConnections)
		.where(
			and(
				eq(folderConnections.id, job.connectionId),
				eq(folderConnections.teamId, job.teamId)
			)
		)
		.limit(1);
	if (!conn || conn.serviceType !== 'git_mirror' || !conn.enabled) return;

	const cfg = decryptConfig(conn.configEncrypted);
	if (!cfg?.repoUrl) {
		logger.error('git-mirror: connection missing/invalid config', { connectionId: conn.id });
		return;
	}
	await validateGitRepoUrl(cfg.repoUrl);

	const start = performance.now();
	try {
		const docs = await fetchCollectionPublishedDocs(db, job.teamId, conn.collectionId);
		const result = await syncToGitMirror(
			{
				repoUrl: cfg.repoUrl,
				branch: cfg.branch,
				pathPrefix: cfg.pathPrefix,
				commitMessageTemplate: cfg.commitMessageTemplate,
				httpsToken: cfg.httpsToken,
			},
			docs,
			{ fullResync: job.fullResync, event: job.trigger, label: conn.id }
		);
		await recordDelivery(
			db,
			conn.id,
			job.teamId,
			job.trigger,
			'success',
			result.durationMs,
			null
		);
		await db
			.update(folderConnections)
			.set({ lastSyncedAt: new Date(), lastErrorAt: null, lastErrorMessage: null })
			.where(eq(folderConnections.id, conn.id));
	} catch (err) {
		const durationMs = Math.round(performance.now() - start);
		const errorMessage = scrubCredentials(err instanceof Error ? err.message : String(err));
		logger.error('git-mirror folder sync failed', {
			connectionId: conn.id,
			error: scrubGitError(err),
		});
		await recordDelivery(
			db,
			conn.id,
			job.teamId,
			job.trigger,
			'failed',
			durationMs,
			errorMessage
		);
		await db
			.update(folderConnections)
			.set({ lastErrorAt: new Date(), lastErrorMessage: errorMessage })
			.where(eq(folderConnections.id, conn.id));
		await checkAndPauseGitMirrorConnection(db, conn.id);
		throw err;
	}
}

async function recordDelivery(
	db: DbOrTx,
	connectionId: string,
	teamId: string,
	trigger: string,
	status: 'success' | 'failed',
	durationMs: number,
	errorMessage: string | null
): Promise<void> {
	await db
		.insert(gitMirrorDeliveries)
		.values({ connectionId, teamId, trigger, status, durationMs, errorMessage })
		.catch((err) =>
			logger.error('git-mirror: failed to record delivery', { connectionId, error: err })
		);
}

/**
 * Rolling-window failure-rate auto-pause for a git-mirror connection (reuses the
 * publishing-channel git-mirror thresholds). Disables the connection so a broken
 * PAT/repo stops retrying within minutes. @internal Exported for regression tests.
 */
export async function checkAndPauseGitMirrorConnection(
	db: DbOrTx,
	connectionId: string
): Promise<void> {
	const {
		gitMirrorFailureTimeWindowSeconds: windowSeconds,
		gitMirrorFailureRateThreshold: rateThreshold,
		gitMirrorMinDeliveriesForAnalysis: minDeliveries,
	} = config.publishingChannel;

	const windowStart = new Date(Date.now() - windowSeconds * 1000);
	const rows = await db
		.select({ status: gitMirrorDeliveries.status })
		.from(gitMirrorDeliveries)
		.where(
			and(
				eq(gitMirrorDeliveries.connectionId, connectionId),
				gte(gitMirrorDeliveries.createdAt, windowStart)
			)
		);
	if (rows.length < minDeliveries) return;

	const failed = rows.filter((r) => r.status === 'failed').length;
	if ((failed / rows.length) * 100 < rateThreshold) return;

	await db
		.update(folderConnections)
		.set({
			enabled: false,
			lastErrorAt: new Date(),
			lastErrorMessage: `Auto-paused: ${failed}/${rows.length} git-mirror syncs failed in the last ${Math.round(windowSeconds / 60)} min`,
		})
		.where(eq(folderConnections.id, connectionId));

	logger.warn('git-mirror connection auto-paused', { connectionId, total: rows.length, failed });
}
