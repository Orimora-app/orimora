/**
 * A3-M-12: per-user collab connection registry + kill-switch.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	registerCollabConnection,
	unregisterCollabConnection,
	terminateUserCollabConnections,
	countCollabConnections,
} from './connection-registry';

function fakeConn() {
	return { close: vi.fn() };
}

describe('collab connection registry (A3-M-12)', () => {
	// The registry is a process-global; use unique user ids per test for isolation.
	let uid: string;
	beforeEach(() => {
		uid = `u-${Math.random().toString(36).slice(2)}`;
	});

	it('tracks and counts a user’s live sockets', () => {
		expect(countCollabConnections(uid)).toBe(0);
		registerCollabConnection(uid, 's1', fakeConn());
		registerCollabConnection(uid, 's2', fakeConn());
		expect(countCollabConnections(uid)).toBe(2);
	});

	it('unregister drops one socket; emptying the set removes the user', () => {
		registerCollabConnection(uid, 's1', fakeConn());
		registerCollabConnection(uid, 's2', fakeConn());
		unregisterCollabConnection(uid, 's1');
		expect(countCollabConnections(uid)).toBe(1);
		unregisterCollabConnection(uid, 's2');
		expect(countCollabConnections(uid)).toBe(0);
	});

	it('terminate closes EVERY live socket and clears the user', () => {
		const c1 = fakeConn();
		const c2 = fakeConn();
		registerCollabConnection(uid, 's1', c1);
		registerCollabConnection(uid, 's2', c2);

		const closed = terminateUserCollabConnections(uid);
		expect(closed).toBe(2);
		expect(c1.close).toHaveBeenCalledTimes(1);
		expect(c2.close).toHaveBeenCalledTimes(1);
		expect(countCollabConnections(uid)).toBe(0);
	});

	it('terminate on a user with no sockets is a no-op (0)', () => {
		expect(terminateUserCollabConnections(uid)).toBe(0);
	});

	it('a throwing close does not stop the others, and still clears', () => {
		const bad = {
			close: vi.fn(() => {
				throw new Error('socket gone');
			}),
		};
		const good = fakeConn();
		registerCollabConnection(uid, 's1', bad);
		registerCollabConnection(uid, 's2', good);

		const closed = terminateUserCollabConnections(uid);
		expect(good.close).toHaveBeenCalledTimes(1); // ran despite the bad one
		expect(closed).toBe(1); // only the successful close is counted
		expect(countCollabConnections(uid)).toBe(0); // cleared regardless
	});

	it('isolates users — terminating one leaves another untouched', () => {
		const mine = fakeConn();
		const other = fakeConn();
		const otherUid = `${uid}-other`;
		registerCollabConnection(uid, 's1', mine);
		registerCollabConnection(otherUid, 's1', other);

		terminateUserCollabConnections(uid);
		expect(mine.close).toHaveBeenCalled();
		expect(other.close).not.toHaveBeenCalled();
		expect(countCollabConnections(otherUid)).toBe(1);
	});
});
