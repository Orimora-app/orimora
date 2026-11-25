import type { RequestHandler } from '@sveltejs/kit';
import type { Queue } from 'bullmq';
import { ok, fail, requireCapabilityUser } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import {
	backupQueue,
	emailQueue,
	gitMirrorQueue,
	pushQueue,
	webhookCleanupQueue,
	webhookQueue,
} from '#lib/server/queues/index.ts';

type JobCounts = Awaited<ReturnType<Queue['getJobCounts']>>;

/**
 * BullMQ queue health for admin monitoring (X.12 + F-09-001 + F-09-002 + F-22-005).
 *
 * Exposes ALL production queues (email, webhook, webhook-cleanup, backup,
 * git-mirror, push) so stuck backup, delivery, or cleanup jobs can be
 * detected. Operators previously had no visibility on the cleanup queues —
 * keep this list in sync whenever a new queue is added in
 * `#lib/server/queues/index.ts`.
 *
 * Requires the `settings.backup` capability (F-10-005: was incorrectly
 * gated on `settings.team_edit` — queue health is an operator concern,
 * not a general settings concern).
 */
const QUEUES = [
	{ name: 'email', queue: emailQueue },
	{ name: 'webhook', queue: webhookQueue },
	{ name: 'webhook-cleanup', queue: webhookCleanupQueue },
	{ name: 'backup', queue: backupQueue },
	{ name: 'git-mirror', queue: gitMirrorQueue },
	{ name: 'push', queue: pushQueue },
] as const;

/**
 * A3-L-19: backlog alert threshold. Retries multiply a queue's depth (a job
 * failing N times re-enters the queue N times), so a transient downstream
 * outage can amplify into a runaway backlog. We don't cap enqueue — dropping
 * work silently is worse — but we DO surface the depth so an operator/alert
 * can react before Redis memory pressure bites. The number is intentionally
 * generous: normal bursts stay well under it, sustained four-figure backlogs
 * are the signal. Tune per deployment after a load test (see queues/CLAUDE.md).
 */
const BACKLOG_ALERT_THRESHOLD = 5_000;

/** Pending = waiting to run + scheduled retries/delays not yet due. */
function pendingDepth(counts: JobCounts): number {
	return (counts.waiting ?? 0) + (counts.delayed ?? 0);
}

/**
 * A queue is considered healthy unless it has failed jobs AND no work in
 * progress (active/waiting) — the worker has stalled with a failure backlog —
 * OR its pending depth has crossed the backlog alert threshold (A3-L-19).
 */
function isHealthy(counts: JobCounts): boolean {
	if (pendingDepth(counts) >= BACKLOG_ALERT_THRESHOLD) return false;
	const failed = counts.failed ?? 0;
	const active = counts.active ?? 0;
	const waiting = counts.waiting ?? 0;
	return failed === 0 || active > 0 || waiting > 0;
}

export const GET: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) return fail('Insufficient permissions', 403);

	try {
		const results = await Promise.all(
			QUEUES.map(async ({ name, queue }) => {
				const counts = await queue.getJobCounts(
					'waiting',
					'active',
					'failed',
					'delayed',
					'completed'
				);
				return [name, { ...counts, healthy: isHealthy(counts) }] as const;
			})
		);

		return ok({
			queues: Object.fromEntries(results),
			checkedAt: new Date().toISOString(),
		});
	} catch (err) {
		// H-1: the Redis/queue backend is unreachable — escalate (it was previously
		// a bare catch that returned 503 with no log at all).
		logger.error('Queue health check failed', {
			error: err instanceof Error ? err.message : String(err),
		});
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'admin.queue.health',
			tags: { subsystem: 'redis' },
		});
		return fail('Could not connect to queue backend', 503);
	}
};
