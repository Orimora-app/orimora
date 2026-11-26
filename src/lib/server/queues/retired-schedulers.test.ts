import { describe, it, expect, afterEach } from 'vitest';
import { Queue } from 'bullmq';
import { config } from '#lib/server/config.ts';
import { RETIRED_SCHEDULERS, removeRetiredSchedulers } from './retired-schedulers';

describe('removeRetiredSchedulers (Redis)', () => {
	const queues: Queue[] = [];

	function tempQueue(): Queue {
		const queue = new Queue(`retired-scheduler-test-${crypto.randomUUID()}`, {
			connection: { url: config.redisUrl },
		});
		queues.push(queue);
		return queue;
	}

	afterEach(async () => {
		for (const queue of queues.splice(0)) {
			await queue.obliterate({ force: true });
			await queue.close();
		}
	});

	it('should remove a retired scheduler and leave the others', async () => {
		const queue = tempQueue();
		await queue.upsertJobScheduler('old-cleanup', { pattern: '17 3 * * *' }, { name: 'x' });
		await queue.upsertJobScheduler('still-owned', { pattern: '0 4 * * *' }, { name: 'y' });

		await removeRetiredSchedulers([{ queue, id: 'old-cleanup', reason: 'test' }]);

		const left = (await queue.getJobSchedulers()).map((s) => s.key);
		expect(left).toEqual(['still-owned']);
	});

	it('should be a no-op when the scheduler is already gone', async () => {
		const queue = tempQueue();

		await expect(
			removeRetiredSchedulers([{ queue, id: 'never-registered', reason: 'test' }])
		).resolves.toBeUndefined();
		expect(await queue.getJobSchedulers()).toEqual([]);
	});

	it('should list the webhook cleanup scheduler that moved to its own queue', () => {
		expect(RETIRED_SCHEDULERS.map((s) => `${s.queue.name}/${s.id}`)).toContain(
			'webhook/cleanup-webhook-deliveries'
		);
	});
});
