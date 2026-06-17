import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { backupQueue } from '$lib/server/queues';
import { logger } from '$lib/server/logger';

export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.backup')) {
		return fail('Insufficient permissions', 403);
	}

	try {
		await backupQueue.add('manual', {}, { jobId: `manual-${Date.now()}` });
		return ok({ queued: true });
	} catch (err) {
		logger.error('Failed to queue backup', {
			error: err instanceof Error ? err.message : String(err),
		});
		return fail('Failed to queue backup', 500);
	}
};
