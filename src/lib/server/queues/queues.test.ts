import { describe, it, expect } from 'vitest';
import {
	emailQueue,
	webhookQueue,
	webhookCleanupQueue,
	backupQueue,
	gitMirrorQueue,
	pushQueue,
} from './index';

/**
 * Shape contract for the queue exports.
 *
 * We intentionally stay at the export-shape level: spinning up real
 * BullMQ Workers needs Redis and lives in integration suites. This file
 * locks down the invariant that the operator-facing queue.health
 * endpoint cannot regress against — F-09-001 was exactly the bug class
 * "queue exists but isn't surfaced to the dashboard", and F-09-002 added
 * a fifth queue (`webhook-cleanup`) that is ALSO at risk of going blind
 * if someone forgets to wire it.
 *
 * If you add a new BullMQ queue: add it here AND in
 * `src/routes/api/admin/queue.health/+server.ts` `QUEUES` array AND in
 * the `queueLabel` switch of the admin dashboard. The matching test in
 * `queue.health.test.ts` enforces the API side.
 */
describe('queues — export shape', () => {
	it('exports a queue per production work class with correct BullMQ names', () => {
		expect(emailQueue.name).toBe('email');
		expect(webhookQueue.name).toBe('webhook');
		expect(webhookCleanupQueue.name).toBe('webhook-cleanup');
		expect(backupQueue.name).toBe('backup');
		expect(gitMirrorQueue.name).toBe('git-mirror');
		expect(pushQueue.name).toBe('push');
	});

	it('separates webhook delivery and webhook cleanup so cleanup cannot be starved (F-09-002)', () => {
		// The fairness fix relies on these being two DIFFERENT BullMQ
		// queues backed by independent worker processes. Sharing a name
		// would put them back on the same worker and silently undo the
		// cleanup-fairness guarantee.
		expect(webhookCleanupQueue.name).not.toBe(webhookQueue.name);
	});
});
