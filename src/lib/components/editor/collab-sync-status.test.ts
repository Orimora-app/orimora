import { describe, it, expect, vi, afterEach } from 'vitest';

// The vitest setup does not compile runes in `.svelte.ts` (see collab-gate.test.ts);
// the class only uses `$state` as a field holder.
vi.hoisted(() => {
	(globalThis as Record<string, unknown>).$state = <T>(value: T): T => value;
});

import {
	CollabSyncStatus,
	SAVED_VISIBLE_MS,
	type UnsyncedChangesSource,
} from './collab-sync-status.svelte';

function fakeProvider() {
	const listeners = new Set<() => void>();
	const source: UnsyncedChangesSource & { set(v: boolean): void; listeners: Set<() => void> } = {
		hasUnsyncedChanges: false,
		on: (_event, fn) => listeners.add(fn),
		off: (_event, fn) => listeners.delete(fn),
		listeners,
		set(v) {
			source.hasUnsyncedChanges = v;
			for (const fn of listeners) fn();
		},
	};
	return source;
}

describe('CollabSyncStatus', () => {
	it('should follow the provider and stop after cleanup', () => {
		const status = new CollabSyncStatus();
		const provider = fakeProvider();

		const stop = status.watch(provider);
		provider.set(true);
		expect(status.hasUnsyncedChanges).toBe(true);
		provider.set(false);
		expect(status.hasUnsyncedChanges).toBe(false);

		stop();
		expect(provider.listeners.size).toBe(0);
	});

	it('should report nothing unsynced without a connection', () => {
		const status = new CollabSyncStatus();

		status.watch(null);

		expect(status.hasUnsyncedChanges).toBe(false);
	});

	afterEach(() => vi.useRealTimers());

	it('should say "saved" for a moment once everything is confirmed', () => {
		vi.useFakeTimers();
		const status = new CollabSyncStatus();
		const provider = fakeProvider();
		status.watch(provider);

		provider.set(true);
		expect(status.justSaved).toBe(false);
		provider.set(false);
		expect(status.justSaved).toBe(true);
		vi.advanceTimersByTime(SAVED_VISIBLE_MS);
		expect(status.justSaved).toBe(false);
	});

	it('should not say "saved" when nothing was pending', () => {
		const status = new CollabSyncStatus();
		const provider = fakeProvider();
		status.watch(provider);

		provider.set(false);

		expect(status.justSaved).toBe(false);
	});
});
