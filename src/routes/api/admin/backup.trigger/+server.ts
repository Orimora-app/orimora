import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { backupQueue } from '#lib/server/queues/index.ts';
import { logger } from '#lib/server/logger.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';

export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}

	try {
		await backupQueue.add('manual', {}, { jobId: `manual-${Date.now()}` });
		return ok({ queued: true });
	} catch (err) {
		// H-1: a failed enqueue means the backup silently never runs — escalate so
		// the gap is visible to ops, not just logged.
		logger.error('Failed to queue backup', {
			error: err instanceof Error ? err.message : String(err),
		});
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'admin.backup.trigger',
			tags: { subsystem: 'redis' },
		});
		return fail('Failed to queue backup', 500);
	}
};
