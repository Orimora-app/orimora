import { describe, it, expect, vi, afterEach } from 'vitest';

// The vitest setup does not compile runes in `.svelte.ts` (see collab-gate.test.ts);
// the class only uses `$state` as a field holder.
vi.hoisted(() => {
	(globalThis as Record<string, unknown>).$state = <T>(value: T): T => value;
});

import {
	CollabSyncStatus,
	SAVED_VISIBLE_MS,
	type SaveStateSource,
} from './collab-sync-status.svelte';

function fakeSource() {
	const listeners = new Set<() => void>();
	const source: SaveStateSource & { set(v: boolean): void; listeners: Set<() => void> } = {
		saving: false,
		on: (fn) => void listeners.add(fn),
		off: (fn) => void listeners.delete(fn),
		listeners,
		set(v) {
			(source as { saving: boolean }).saving = v;
			for (const fn of listeners) fn();
		},
	};
	return source;
}

describe('CollabSyncStatus', () => {
	afterEach(() => vi.useRealTimers());

	it('should follow the source and stop after cleanup', () => {
		const status = new CollabSyncStatus();
		const source = fakeSource();

		const stop = status.watch(source);
		source.set(true);
		expect(status.hasUnsyncedChanges).toBe(true);
		source.set(false);
		expect(status.hasUnsyncedChanges).toBe(false);

		stop();
		expect(source.listeners.size).toBe(0);
	});

	it("should forget the previous document's buffer when the connection goes", () => {
		const status = new CollabSyncStatus();
		const stop = status.watch(fakeSource());
		status.keptOnDevice = true;

		stop();

		expect(status.keptOnDevice).toBe(false);
	});

	it('should report nothing unsaved without a connection', () => {
		const status = new CollabSyncStatus();

		status.watch(null);

		expect(status.hasUnsyncedChanges).toBe(false);
	});

	it('should say "saved" for a moment once everything is stored', () => {
		vi.useFakeTimers();
		const status = new CollabSyncStatus();
		const source = fakeSource();
		status.watch(source);

		source.set(true);
		expect(status.justSaved).toBe(false);
		source.set(false);
		expect(status.justSaved).toBe(true);
		vi.advanceTimersByTime(SAVED_VISIBLE_MS);
		expect(status.justSaved).toBe(false);
	});

	it('should warn on unload only when unsaved changes are not kept on the device', () => {
		const status = new CollabSyncStatus();
		const source = fakeSource();
		status.watch(source);
		source.set(true);
		const event = () => ({ preventDefault: vi.fn() }) as unknown as BeforeUnloadEvent;

		const unprotected = event();
		status.guardUnload(unprotected);
		status.keptOnDevice = true;
		const kept = event();
		status.guardUnload(kept);

		expect(unprotected.preventDefault).toHaveBeenCalled();
		expect(kept.preventDefault).not.toHaveBeenCalled();
	});
});
