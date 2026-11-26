/**
 * One-time tasks at process start, called from the bootstrap guard in
 * `hooks.server.ts`. Each is fire-and-forget: a failure is logged and must not
 * keep the server from taking traffic.
 */
import type { DbOrTx } from '#lib/server/db/index.ts';
import { reportMailDeliveryAtStartup } from '#lib/server/email/delivery-status.ts';
import { reportFirstAccountAtStartup } from './firstAccountNotice';
import { logger } from '#lib/server/logger.ts';
import { seedBadges } from '#lib/server/gamification/gamification-config.ts';
import { bootstrapSystemGroups } from './bootstrapSystemGroups';
import { removeRetiredSchedulers } from '#lib/server/queues/retired-schedulers.ts';

export function runStartupTasks(db: DbOrTx): void {
	bootstrapSystemGroups(db).catch((err) =>
		logger.error('System groups bootstrap failed', { error: err })
	);

	seedBadges(db).catch((err) => logger.error('Badge seeding failed', { error: err }));

	// Sign-in depends on mail; say so in the log when it cannot be delivered.
	void reportMailDeliveryAtStartup();

	// An instance without accounts: say how the first one is created.
	reportFirstAccountAtStartup(db).catch((err) =>
		logger.error('First-account startup check failed', { error: err })
	);

	// Schedulers an earlier release registered stay in Redis until removed.
	void removeRetiredSchedulers();
}
