/**
 * audit-export — ending a reserved connection that still holds the session
 * lock (A3-L-14). Needs real connections, so it uses the shared pool.
 */
import { describe, expect, it } from 'vitest';
import { getSharedTestDb } from '../../../tests/helpers/db';
import { terminateReservedConnection } from './audit-export';

/** A key no other test uses. */
const LOCK_KEY = 918_273_645;

describe('terminateReservedConnection', () => {
	it('should drop the session lock the connection still holds and keep the pool usable', async () => {
		const client = getSharedTestDb().$client;
		const reserved = await client.reserve();
		const [backend] = await reserved<{ pid: number }[]>`select pg_backend_pid() as pid`;
		await reserved`select pg_advisory_lock(${LOCK_KEY})`;

		await terminateReservedConnection(reserved);

		const [locks] = await client<{ held: number }[]>`
			select count(*)::int as held from pg_locks
			where locktype = 'advisory' and pid = ${backend!.pid}`;
		expect(locks?.held).toBe(0);
		// Another connection can take the lock again: nothing is stalled.
		const other = await client.reserve();
		try {
			const [retry] = await other<{ locked: boolean }[]>`
				select pg_try_advisory_lock(${LOCK_KEY}) as locked`;
			expect(retry?.locked).toBe(true);
			await other`select pg_advisory_unlock(${LOCK_KEY})`;
		} finally {
			other.release();
		}
	});
});
