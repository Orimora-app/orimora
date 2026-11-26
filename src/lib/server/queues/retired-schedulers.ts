/**
 * Job schedulers that earlier releases registered and the current code no
 * longer owns.
 *
 * A scheduler lives in Redis, not in the code: removing its
 * `upsertJobScheduler` call leaves it firing on every instance that ever ran
 * the old release. Each entry here is removed at startup; removing one that is
 * already gone is a no-op, so entries can stay until every installation has
 * started a release that carries them.
 */
import type { Queue } from 'bullmq';
import { logger } from '#lib/server/logger.ts';
import { webhookQueue } from './index.ts';

export interface RetiredScheduler {
	queue: Queue;
	id: string;
	/** Why it was retired, for the log line. */
	reason: string;
}

export const RETIRED_SCHEDULERS: readonly RetiredScheduler[] = [
	{
		// F-09-002 moved the daily cleanup to the `webhook-cleanup` queue. The old
		// scheduler kept dropping a job without a webhook ID into the delivery
		// queue every day, where it failed and was retried.
		queue: webhookQueue,
		id: 'cleanup-webhook-deliveries',
		reason: 'moved to the webhook-cleanup queue (F-09-002)',
	},
];

/** Removes the given schedulers. Failures are logged, never thrown. */
export async function removeRetiredSchedulers(
	entries: readonly RetiredScheduler[] = RETIRED_SCHEDULERS
): Promise<void> {
	for (const { queue, id, reason } of entries) {
		try {
			const removed = await queue.removeJobScheduler(id);
			if (removed) {
				logger.info('Removed retired job scheduler', {
					queue: queue.name,
					schedulerId: id,
					reason,
				});
			}
		} catch (err) {
			logger.error('Failed to remove retired job scheduler', {
				queue: queue.name,
				schedulerId: id,
				error: err,
			});
		}
	}
}
