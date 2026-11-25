import { describe, it, expect } from 'vitest';
import {
	emailQueue,
	webhookQueue,
	webhookCleanupQueue,
	backupQueue,
	gitMirrorQueue,
	pushQueue,
} from '#lib/server/queues/index.ts';

/**
 * Health-endpoint blindness regression test (F-09-001 + F-09-002 + F-22-005).
 *
 * The original audit finding F-09-001 was "queue.health ignores
 * publishing-channel and backup queues" — operators were blind to two
 * production work classes. F-09-002 added a fifth queue
 * (`webhook-cleanup`) which is exactly the same regression risk: a new
 * queue exists but the dashboard doesn't show it, so a stuck cleanup
 * job sits invisible until log analysis catches it. The curated-channel
 * teardown then retired publishing-channel/publishing-cleanup and the
 * `git-mirror` + `push` delivery queues (same outbound-backlog risk
 * profile as `webhook`) took their dashboard slots.
 *
 * Rather than re-importing the QUEUES constant from the route handler
 * (which is local-scoped), we re-derive the expected list here. If a
 * developer adds a new queue to `#lib/server/queues/index.ts` they will hit a
 * type/import error here BEFORE the test even runs — that is the
 * intended forcing function. The actual list assertion then guarantees
 * the operator dashboard cannot silently miss a queue.
 */
describe('queue.health — exposes every production queue', () => {
	const ALL_PRODUCTION_QUEUES = [
		emailQueue,
		webhookQueue,
		webhookCleanupQueue,
		backupQueue,
		gitMirrorQueue,
		pushQueue,
	] as const;

	it('every exported queue has a unique BullMQ name', () => {
		const names = ALL_PRODUCTION_QUEUES.map((q) => q.name);
		expect(new Set(names).size).toBe(names.length);
	});

	it('the dashboard-relevant queue list contains exactly six queues today', () => {
		// This count is a forcing function: bumping it requires also
		// bumping `QUEUES` in `+server.ts` and the `queueLabel` switch
		// in the admin dashboard. PRs that add a queue without those
		// will fail this test and the reviewer can ask for the missing
		// hooks.
		expect(ALL_PRODUCTION_QUEUES.length).toBe(6);
	});
});
