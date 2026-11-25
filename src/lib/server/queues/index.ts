import { Queue, Worker } from 'bullmq';
import { randomUUID } from 'crypto';
import { and, eq, gte, lt } from 'drizzle-orm';
import { config } from '../config';
import { encrypt, decrypt } from '../crypto';
import { logger } from '../logger';
import { getErrorTracker } from '../observability/error-tracker';
import { sendEmail } from '../email';
import { escapeHtml } from '../email/translations';
import { getDb } from '../db';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { pushDeliveries, gitMirrorDeliveries, webhookDeliveries, webhooks } from '../db/schema';
import type { WebhookPayload } from '../services/webhooks';

/** How long to wait after the last edit before firing a document.updated webhook. */
const DEBOUNCE_MS = 5 * 60 * 1_000;

interface DebouncedDocUpdateJob {
	webhookId: string;
	url: string;
	teamId: string;
	documentId: string;
	actorId: string;
}

const connection = { url: config.redisUrl };

export const emailQueue = new Queue('email', {
	connection,
	defaultJobOptions: {
		removeOnComplete: 100,
		removeOnFail: 1000,
		attempts: 3,
		backoff: { type: 'exponential', delay: 2000 },
	},
});

export const webhookQueue = new Queue('webhook', {
	connection,
	defaultJobOptions: {
		removeOnComplete: 200,
		removeOnFail: 500,
		attempts: 5,
		backoff: { type: 'exponential', delay: 3000 },
	},
});

/**
 * Dedicated queue for the daily webhook-deliveries cleanup cron (F-09-002).
 *
 * Splitting cleanup off the main `webhook` queue solves a fairness issue:
 * with a single shared worker, a burst of slow deliveries at 03:17 UTC
 * could push the daily DELETE cron arbitrarily far back. The cleanup is
 * a single bulk DELETE — it doesn't benefit from being interleaved with
 * delivery work and shouldn't compete for the delivery worker's slot.
 *
 * Job options: only one cleanup ever runs (cron-driven), retries don't
 * fix DB errors, and we don't want a backlog if Redis was down — single
 * attempt + minimal log retention is intentional.
 */
export const webhookCleanupQueue = new Queue('webhook-cleanup', {
	connection,
	defaultJobOptions: {
		removeOnComplete: 30,
		removeOnFail: 50,
		attempts: 1,
	},
});

/**
 * Audit SIEM export (E3.2). A repeatable drain pushes new audit events to the
 * configured sinks. Single attempt — the cursor is the source of truth, so a
 * failed run simply replays from the cursor on the next tick.
 */
export const auditExportQueue = new Queue('audit-export', {
	connection,
	defaultJobOptions: {
		removeOnComplete: 20,
		removeOnFail: 50,
		attempts: 1,
	},
});

export const backupQueue = new Queue('backup', {
	connection,
	defaultJobOptions: {
		removeOnComplete: 10,
		removeOnFail: 50,
		// F-09-003: a single transient glitch (network blip to S3, brief
		// pg_dump connection reset, momentary disk-full on the backup
		// volume) used to mean a missed backup until the next cron tick
		// 24h later. 3 attempts with exponential backoff (5s → 25s →
		// 125s) gives the operator a self-healing window for routine
		// flakiness without flooding logs on a hard outage. The runner
		// is itself idempotent (writes a fresh dump file each time) so
		// retries never corrupt or duplicate state.
		attempts: 3,
		backoff: { type: 'exponential', delay: 5000 },
	},
});

/**
 * "Senden an" (Mechanik B): document push to scopeless endpoints. Own queue
 * (not the publishing-channel one) so it stays independent of the curated
 * publishing system that is slated for teardown.
 */
export const pushQueue = new Queue('push', {
	connection,
	defaultJobOptions: {
		removeOnComplete: 200,
		removeOnFail: 500,
		attempts: 5,
		backoff: { type: 'exponential', delay: 3000 },
	},
});

/**
 * Folder-connection git-mirror (design-git-mirror-connection.md). Own queue,
 * decoupled from the publishing-channel git-mirror so it survives the curated
 * teardown. Also runs the daily git_mirror_deliveries retention + temp-dir sweep.
 */
export const gitMirrorQueue = new Queue('git-mirror', {
	connection,
	defaultJobOptions: {
		removeOnComplete: true,
		removeOnFail: 200,
		attempts: 3,
		backoff: { type: 'exponential', delay: 10_000 },
	},
});

let _emailWorker: Worker | null = null;
let _gitMirrorWorker: Worker | null = null;
let _webhookWorker: Worker | null = null;
let _webhookCleanupWorker: Worker | null = null;
let _backupWorker: Worker | null = null;
let _pushWorker: Worker | null = null;
let _auditExportWorker: Worker | null = null;

type DeliverFn = typeof import('../services/webhooks').deliverWebhook;
type BuildHeadersFn = typeof import('../services/webhooks').buildRequestHeaders;

/**
 * Core delivery logic shared by immediate and debounced webhook jobs.
 * 1. Persists a delivery record BEFORE the HTTP call (so crashes are logged).
 * 2. Performs the HTTP call.
 * 3. Updates the delivery record with the result.
 * 4. Triggers auto-disable analysis on failure.
 */
export async function _executeDelivery(
	db: Db,
	webhookId: string,
	teamId: string,
	url: string,
	secret: string,
	payload: WebhookPayload,
	deliverWebhook: DeliverFn,
	buildRequestHeaders: BuildHeadersFn
): Promise<void> {
	const body = JSON.stringify(payload);
	const requestHeaders = buildRequestHeaders(secret, payload, body);

	// Insert record BEFORE the HTTP call so crashes/timeouts are still logged.
	// F-05-002: teamId is denormalised onto the row so the delivery survives
	// hard-deletion of the parent webhook (which now SETs NULL on webhook_id).
	let deliveryId: string | undefined;
	try {
		const [row] = await db
			.insert(webhookDeliveries)
			.values({
				webhookId,
				teamId,
				event: payload.event,
				url,
				requestBody: body,
				// F-05-016: jsonb column — store the object directly.
				requestHeaders,
				success: false,
			})
			.returning({ id: webhookDeliveries.id });
		deliveryId = row?.id;
	} catch (err) {
		logger.error('Failed to create webhook delivery record', { webhookId, error: err });
		// P0-6: a DB failure here silently loses the delivery audit record — escalate
		// to the tracker so it is not invisible to ops (IDs only, no PII/secrets).
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'webhook.delivery',
			tags: { subsystem: 'db', stage: 'create_record' },
		});
	}

	const result = await deliverWebhook(url, body, requestHeaders, payload.event);

	// Update record with actual outcome.
	if (deliveryId) {
		try {
			await db
				.update(webhookDeliveries)
				.set({
					success: result.success,
					responseStatus: result.responseStatus,
					responseBody: result.responseBody,
					// F-05-016: jsonb column — store the object directly (null stays null).
					responseHeaders: result.responseHeaders,
					durationMs: result.durationMs,
				})
				.where(eq(webhookDeliveries.id, deliveryId));
		} catch (err) {
			logger.error('Failed to update webhook delivery record', { deliveryId, error: err });
			// P0-6: escalate — the recorded delivery outcome is now lost on a DB fault.
			getErrorTracker().captureException(err, {
				level: 'error',
				transaction: 'webhook.delivery',
				tags: { subsystem: 'db', stage: 'update_record' },
			});
		}
	}

	if (result.success) {
		// F-22-012: stamp lastDeliveryAt AFTER a confirmed successful delivery.
		// Previously this was set at enqueue time in dispatchWebhookEvent, causing
		// the UI to show "Last delivery X min ago" even when all deliveries failed.
		await db
			.update(webhooks)
			.set({ lastDeliveryAt: new Date() })
			.where(eq(webhooks.id, webhookId))
			.catch((err) =>
				logger.error('Failed to update lastDeliveryAt', { webhookId, error: err })
			);
	} else {
		// Auto-disable analysis: check failure rate within the rolling time window.
		await _checkAndDisableWebhook(db, webhookId).catch((err) =>
			logger.error('Webhook auto-disable check failed', { webhookId, error: err })
		);
		throw new Error(`Webhook delivery failed for ${webhookId} → ${url}`);
	}
}

/**
 * Checks the failure rate of a webhook within the configured time window.
 * Disables the webhook and queues an email notification when the threshold is exceeded.
 */
async function _checkAndDisableWebhook(db: Db, webhookId: string): Promise<void> {
	const { failureTimeWindowSeconds, failureRateThreshold, minDeliveriesForAnalysis } =
		config.webhook;

	const windowStart = new Date(Date.now() - failureTimeWindowSeconds * 1000);
	const deliveries = await db
		.select({ success: webhookDeliveries.success })
		.from(webhookDeliveries)
		.where(
			and(
				eq(webhookDeliveries.webhookId, webhookId),
				gte(webhookDeliveries.createdAt, windowStart)
			)
		);

	if (deliveries.length < minDeliveriesForAnalysis) return;

	const failed = deliveries.filter((d) => !d.success).length;
	const failureRate = (failed / deliveries.length) * 100;

	if (failureRate < failureRateThreshold) return;

	logger.warn('Disabling webhook due to high failure rate', {
		webhookId,
		failureRate: Math.round(failureRate * 10) / 10,
		threshold: failureRateThreshold,
		windowSeconds: failureTimeWindowSeconds,
		total: deliveries.length,
		failed,
	});

	const [wh] = await db
		.update(webhooks)
		.set({ enabled: false })
		.where(eq(webhooks.id, webhookId))
		.returning({ createdById: webhooks.createdById, name: webhooks.name });

	// Queue email notification to the webhook creator.
	if (wh?.createdById) {
		const { users } = await import('../db/schema');
		const [creator] = await db
			.select({ email: users.email, name: users.name })
			.from(users)
			.where(eq(users.id, wh.createdById))
			.limit(1);

		if (creator) {
			// F-20-004: escape all user-controlled values (creator.name + wh.name) before
			// embedding into HTML. Webhook-Creator can name their webhook anything, and a
			// display-name containing `<img onerror=...>` would otherwise render as live
			// HTML in their own inbox. Self-XSS only today, but violates the F-14-001
			// safe-by-default policy. Long-term fix: migrate to renderXxxEmail with emailT
			// translations (also adds i18n + branding + dark-mode).
			const safeName = escapeHtml(wh.name);
			const safeCreatorName = escapeHtml(creator.name ?? creator.email);
			await queueEmail(
				creator.email,
				`Webhook "${wh.name}" was automatically disabled`,
				`<p>Hi ${safeCreatorName},</p>
<p>Your webhook <strong>"${safeName}"</strong> was automatically disabled because more than
${failureRateThreshold}% of deliveries failed in the last
${Math.round(failureTimeWindowSeconds / 60)} minutes (${failed} of ${deliveries.length} attempts).</p>
<p>Please check the endpoint URL and re-enable the webhook in your settings once the issue is resolved.</p>`
			);
		}
	}
}

/**
 * Starts background workers. Called once on server startup.
 * Safe to call multiple times (idempotent).
 */
export function startWorkers(): void {
	if (_emailWorker) return;

	// A3-L-15: sweep orphaned git-mirror temp dirs ON STARTUP, not only in the
	// daily cron. A SIGKILL/OOM mid-publish leaves a working dir whose .git/config
	// embeds the customer's HTTPS PAT; relying on the daily sweep alone left that
	// secret on disk for up to ~24h after a crash+restart. Fire-and-forget.
	void (async () => {
		try {
			const { sweepOrphanedGitMirrorDirs } = await import('../services/git-mirror-core');
			await sweepOrphanedGitMirrorDirs();
		} catch (err) {
			logger.warn('Git-mirror startup sweep failed', { error: err });
		}
	})();

	_emailWorker = new Worker(
		'email',
		async (job) => {
			const data = job.data as {
				enc?: string;
				to?: string;
				subject?: string;
				html?: string;
				text?: string;
			};
			// A3-H-16: decrypt the payload. Tolerate legacy cleartext jobs that may
			// still be in-flight across the deploy (no `enc` field).
			const payload = data.enc
				? (JSON.parse(decrypt(data.enc, config.emailQueueSecret)) as {
						to: string;
						subject: string;
						html: string;
						text?: string;
					})
				: { to: data.to!, subject: data.subject!, html: data.html!, text: data.text };
			await sendEmail(payload);
		},
		{ connection }
	);

	_emailWorker.on('completed', (job) => {
		logger.info('Email job completed', { jobId: job.id });
	});

	_emailWorker.on('failed', (job, err) => {
		logger.error('Email job failed', { jobId: job?.id, error: err });
	});

	_webhookWorker = new Worker(
		'webhook',
		async (job) => {
			const { deliverWebhook, buildRequestHeaders } = await import('../services/webhooks');

			// ── Debounced document.updated ─────────────────────────────────────────
			if (job.name === 'debounced-deliver') {
				const { webhookId, url, teamId, documentId, actorId } =
					job.data as DebouncedDocUpdateJob;

				const { findDocument } = await import('../services/document-queries');
				const { buildDocumentModel, loadWebhookSecretById } =
					await import('../services/webhooks');
				const db = getDb();

				// A3-M-25: resolve the signing secret from the DB at delivery time
				// instead of carrying it through the Redis payload. If the webhook
				// was deleted in the debounce window, there is nothing to sign for.
				const secret = await loadWebhookSecretById(db, webhookId);
				if (secret === null) return;

				const doc = await findDocument(db, documentId, teamId);

				// Skip delivery if the document was deleted or is still a draft.
				if (!doc || !doc.publishedAt) return;

				const payload: WebhookPayload = {
					id: randomUUID(),
					actorId: doc.lastModifiedById ?? actorId,
					webhookSubscriptionId: webhookId,
					createdAt: new Date().toISOString(),
					event: 'document.updated',
					payload: { id: documentId, model: buildDocumentModel(doc) },
				};

				await _executeDelivery(
					db,
					webhookId,
					teamId,
					url,
					secret,
					payload,
					deliverWebhook,
					buildRequestHeaders
				);
				return;
			}

			// ── Standard immediate delivery ────────────────────────────────────────
			const { webhookId, url, teamId, payload } = job.data as {
				webhookId: string;
				url: string;
				teamId: string;
				payload: WebhookPayload;
			};
			const db = getDb();

			// A3-M-25: resolve the signing secret from the DB at delivery time
			// instead of carrying it through the Redis payload.
			const { loadWebhookSecretById } = await import('../services/webhooks');
			const secret = await loadWebhookSecretById(db, webhookId);
			if (secret === null) return;

			await _executeDelivery(
				db,
				webhookId,
				teamId,
				url,
				secret,
				payload,
				deliverWebhook,
				buildRequestHeaders
			);
		},
		// Concurrency 5: deliveries are I/O-bound (HTTP + 2-3 short DB
		// queries). The previous default of 1 capped throughput at
		// roughly `1 / avg_delivery_seconds` per process — a slow
		// downstream endpoint (e.g. 2s p95) put a hard 30/min ceiling on
		// ALL webhooks. 5 parallel workers raise that ceiling without
		// straining Redis (each open job costs one connection slot)
		// or risking thundering-herd on any single endpoint (per-host
		// fan-out is naturally bounded by how many distinct subscribers
		// fire at once). Cleanup runs in its own queue (see below) so
		// fairness with the daily DELETE is no longer at stake here.
		{ connection, concurrency: 5 }
	);

	_webhookWorker.on('completed', (job) => {
		logger.info('Webhook delivered', { jobId: job.id });
	});

	_webhookWorker.on('failed', (job, err) => {
		logger.error('Webhook delivery failed', { jobId: job?.id, error: err });
	});

	// Dedicated cleanup worker (F-09-002). Concurrency 1 is correct: the
	// DELETE is global and there is only ever one cleanup job pending at a
	// time (driven by `upsertJobScheduler` below).
	_webhookCleanupWorker = new Worker(
		'webhook-cleanup',
		async (job) => {
			if (job.name !== 'cleanup-deliveries') return;
			const db = getDb();
			const cutoff = new Date(
				Date.now() - config.webhook.deliveryRetentionDays * 24 * 60 * 60 * 1000
			);
			await db.delete(webhookDeliveries).where(lt(webhookDeliveries.createdAt, cutoff));
			logger.info('Webhook deliveries cleanup done', {
				olderThanDays: config.webhook.deliveryRetentionDays,
			});
		},
		{ connection }
	);

	_webhookCleanupWorker.on('failed', (job, err) => {
		logger.error('Webhook cleanup failed', { jobId: job?.id, error: err });
	});

	_backupWorker = new Worker(
		'backup',
		async (job) => {
			if (job.name === 'scheduled' || job.name === 'manual') {
				const { runScheduledBackup } = await import('../services/backup');
				await runScheduledBackup();
			}
		},
		{ connection }
	);

	_backupWorker.on('completed', (job) => {
		logger.info('Backup job completed', { jobId: job.id, name: job.name });
	});

	_backupWorker.on('failed', (job, err) => {
		logger.error('Backup job failed', { jobId: job?.id, error: err });
	});

	if (config.backup.enabled) {
		backupQueue
			.upsertJobScheduler(
				'daily-backup',
				{ pattern: config.backup.schedule },
				{ name: 'scheduled' }
			)
			.then(() =>
				logger.info('Backup scheduler registered', { schedule: config.backup.schedule })
			)
			.catch((err) => logger.error('Failed to register backup scheduler', { error: err }));
	}

	// Daily cleanup of old webhook delivery logs (runs at 03:17 UTC to spread load).
	// Lives on the dedicated `webhook-cleanup` queue so a backlog of slow
	// deliveries on the main `webhook` queue can never delay it.
	webhookCleanupQueue
		.upsertJobScheduler(
			'cleanup-webhook-deliveries',
			{ pattern: '17 3 * * *' },
			{ name: 'cleanup-deliveries' }
		)
		.then(() =>
			logger.info('Webhook delivery cleanup scheduler registered', {
				retentionDays: config.webhook.deliveryRetentionDays,
			})
		)
		.catch((err) =>
			logger.error('Failed to register webhook cleanup scheduler', { error: err })
		);

	// "Senden an" (Mechanik B): document push to scopeless endpoints. The worker
	// resolves the signing secret from the DB at delivery time (never in Redis).
	_pushWorker = new Worker(
		'push',
		async (job) => {
			if (job.name === 'cleanup') {
				const db = getDb();
				const cutoff = new Date(
					Date.now() - config.webhook.deliveryRetentionDays * 24 * 60 * 60 * 1000
				);
				await db.delete(pushDeliveries).where(lt(pushDeliveries.createdAt, cutoff));
				logger.info('Push deliveries cleanup done', {
					olderThanDays: config.webhook.deliveryRetentionDays,
				});
				return;
			}
			const { executePushDelivery } = await import('../services/push-endpoints');
			await executePushDelivery(
				getDb(),
				job.data as import('../services/push-endpoints').PushDeliveryJob
			);
		},
		{ connection, concurrency: 5 }
	);
	_pushWorker.on('failed', (job, err) => {
		logger.error('Push delivery failed', { jobId: job?.id, error: err });
	});

	// Daily push_deliveries retention sweep (30 d via webhook.deliveryRetentionDays)
	// keeps the auto-pause window bounded. Own queue by design (decoupled from
	// publishing-cleanup, which is slated for teardown).
	pushQueue
		.upsertJobScheduler(
			'cleanup-push-deliveries',
			{ pattern: '23 3 * * *' },
			{ name: 'cleanup' }
		)
		.catch((err) => logger.error('Failed to register push cleanup scheduler', { error: err }));

	// Folder-connection git-mirror: push a collection's published docs to a repo.
	// 'cleanup' prunes the git_mirror_deliveries window + sweeps orphaned temp dirs
	// (each embeds a PAT in .git/config). Concurrency 1 — git work is heavy + serial.
	_gitMirrorWorker = new Worker(
		'git-mirror',
		async (job) => {
			if (job.name === 'cleanup') {
				const db = getDb();
				const cutoff = new Date(
					Date.now() -
						config.publishingChannel.deliveryRetentionDays * 24 * 60 * 60 * 1000
				);
				await db
					.delete(gitMirrorDeliveries)
					.where(lt(gitMirrorDeliveries.createdAt, cutoff));
				const { sweepOrphanedGitMirrorDirs } = await import('../services/git-mirror-core');
				await sweepOrphanedGitMirrorDirs();
				return;
			}
			const { executeFolderGitMirrorSync } = await import('../services/folder-git-mirror');
			await executeFolderGitMirrorSync(
				getDb(),
				job.data as import('../services/folder-git-mirror').FolderGitMirrorJob
			);
		},
		{ connection, concurrency: 1 }
	);
	_gitMirrorWorker.on('failed', (job, err) => {
		logger.error('Git-mirror folder sync failed', { jobId: job?.id, error: err });
	});
	gitMirrorQueue
		.upsertJobScheduler('cleanup-git-mirror', { pattern: '41 4 * * *' }, { name: 'cleanup' })
		.catch((err) =>
			logger.error('Failed to register git-mirror cleanup scheduler', { error: err })
		);

	// Audit SIEM export (E3.2): a repeatable drain. The worker is concurrency 1 and
	// the drain takes a Postgres advisory lock, so even across instances only one
	// export runs at a time (ordering safety).
	_auditExportWorker = new Worker(
		'audit-export',
		async (job) => {
			if (job.name !== 'drain') return;
			const { runAuditExport } = await import('../services/audit-export');
			const res = await runAuditExport(getDb());
			if (res.exported > 0) {
				logger.info('Audit export drained', {
					exported: res.exported,
					batches: res.batches,
				});
			}
		},
		{ connection }
	);

	_auditExportWorker.on('failed', (job, err) => {
		logger.error('Audit export job failed', { jobId: job?.id, error: err });
	});

	if (
		config.auditExport.httpUrl ||
		config.auditExport.syslogHost ||
		config.auditExport.filePath
	) {
		auditExportQueue
			.upsertJobScheduler(
				'audit-export-drain',
				{ every: Math.max(5, config.auditExport.flushIntervalSeconds) * 1000 },
				{ name: 'drain' }
			)
			.then(() =>
				logger.info('Audit export scheduler registered', {
					everySeconds: config.auditExport.flushIntervalSeconds,
				})
			)
			.catch((err) =>
				logger.error('Failed to register audit export scheduler', { error: err })
			);
	}

	logger.info('Background workers started');
}

/**
 * F-22-001: Gracefully stops all BullMQ workers and queues.
 *
 * Must be called from the process-level SIGTERM/SIGINT handler in
 * `server.js` BEFORE `process.exit(0)`. `worker.close()` blocks until
 * the worker's CURRENTLY running job finishes — exactly the deploy-
 * safety guarantee we want: no half-sent emails, no half-pushed
 * git-mirrors, no orphaned `pending` delivery rows.
 *
 * Order matters:
 *   1. close workers first — they stop picking up new jobs but finish
 *      what they have. New work that enters the queue during the drain
 *      stays queued for the next process instance.
 *   2. then close queues — releases their Redis connections.
 *
 * Idempotent and safe to call from both signals (some orchestrators
 * send SIGTERM then SIGINT). Logs at info-level so deploy operators
 * can verify the drain ran in the Coolify log timeline.
 */
export async function stopWorkers(): Promise<void> {
	logger.info('Background workers shutting down');

	const workers = [
		_emailWorker,
		_webhookWorker,
		_webhookCleanupWorker,
		_backupWorker,
		_pushWorker,
		_gitMirrorWorker,
		_auditExportWorker,
	].filter((w): w is Worker => w !== null);

	// Worker.close() blocks until the active job for that worker finishes
	// (or its own job-level timeout fires). Run them in parallel so the
	// slowest worker — not the sum — caps deploy-shutdown time.
	await Promise.allSettled(
		workers.map((w) =>
			w.close().catch((err) => logger.error('Worker close failed', { error: err }))
		)
	);

	_emailWorker = null;
	_webhookWorker = null;
	_webhookCleanupWorker = null;
	_backupWorker = null;
	_pushWorker = null;
	_gitMirrorWorker = null;
	_auditExportWorker = null;

	await Promise.allSettled([
		emailQueue.close(),
		webhookQueue.close(),
		webhookCleanupQueue.close(),
		backupQueue.close(),
		pushQueue.close(),
		gitMirrorQueue.close(),
		auditExportQueue.close(),
	]);

	logger.info('Background workers stopped');
}

export async function queueEmail(
	to: string,
	subject: string,
	html: string,
	text?: string
): Promise<void> {
	// A3-H-16: the rendered email body carries magic-link / email-change /
	// account-deletion tokens in its links — encrypt the payload so it is not
	// cleartext at rest in Redis (removeOnComplete keeps completed jobs a while).
	const enc = encrypt(JSON.stringify({ to, subject, html, text }), config.emailQueueSecret);
	await emailQueue.add('send', { enc });
}

export async function queueWebhookDelivery(
	webhookId: string,
	url: string,
	teamId: string,
	payload: WebhookPayload
): Promise<void> {
	// teamId is denormalised onto the delivery row by the worker (F-05-002) so
	// the log survives hard-deletion of the parent webhook.
	// A3-M-25: the signing secret is NOT enqueued — the worker resolves it at
	// delivery time so no plaintext secret sits in the Redis payload.
	await webhookQueue.add('deliver', { webhookId, url, teamId, payload });
}

/**
 * Queues a "Senden an" (Mechanik B) document push. The signing secret is NOT
 * enqueued — `executePushDelivery` resolves it from the DB at delivery time.
 * Stable jobId dedups rapid re-sends of the same document to the same endpoint.
 */
export async function queuePushDelivery(
	job: import('../services/push-endpoints').PushDeliveryJob
): Promise<void> {
	const jobId = `push__${job.endpointId}__${job.documentId}__${job.trigger}`;
	await pushQueue.add('deliver', job, { jobId });
}

/** Debounce window for git-mirror syncs — coalesces rapid publishes per connection. */
const GIT_MIRROR_DEBOUNCE_MS = 30_000;

/**
 * Queues a folder-connection git-mirror sync (debounced per connection). The PAT
 * is NOT enqueued — `executeFolderGitMirrorSync` decrypts the config at sync time.
 * Manual resyncs pass `delay: 0` to run immediately.
 */
export async function queueFolderGitMirror(
	job: import('../services/folder-git-mirror').FolderGitMirrorJob,
	opts: { immediate?: boolean } = {}
): Promise<void> {
	const jobId = `folder-git-mirror__${job.connectionId}`;
	await gitMirrorQueue.remove(jobId).catch(() => {});
	await gitMirrorQueue.add('sync', job, {
		jobId,
		delay: opts.immediate ? 0 : GIT_MIRROR_DEBOUNCE_MS,
	});
}

/**
 * Queues a debounced document.updated webhook delivery.
 * Resets the 5-minute timer on every call for the same webhook+document pair,
 * so the webhook only fires after the document has been idle for 5 minutes.
 * The worker fetches fresh document state at delivery time and skips drafts.
 */
export async function queueDebouncedDocumentUpdate(
	webhookId: string,
	url: string,
	teamId: string,
	documentId: string,
	actorId: string
): Promise<void> {
	// BullMQ rejects custom job IDs containing ':' (Redis key separator).
	const jobId = `debounce__doc-updated__${webhookId}__${documentId}`;
	// Remove any existing delayed job for this webhook+document to reset the timer.
	await webhookQueue.remove(jobId).catch(() => {});
	// A3-M-25: the signing secret is NOT enqueued — the worker resolves it at
	// delivery time so no plaintext secret sits in the Redis payload.
	await webhookQueue.add(
		'debounced-deliver',
		{ webhookId, url, teamId, documentId, actorId } satisfies DebouncedDocUpdateJob,
		{
			jobId,
			delay: DEBOUNCE_MS,
			removeOnComplete: true,
			removeOnFail: 200,
			attempts: 3,
			backoff: { type: 'exponential', delay: 5000 },
		}
	);
}
