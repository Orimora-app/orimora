import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The vitest setup does not compile runes in `.svelte.ts`; this class only uses
// `$state` as a plain field holder, so an identity stand-in is enough here.
vi.hoisted(() => {
	(globalThis as Record<string, unknown>).$state = <T>(value: T): T => value;
});

import { CollabGate, COLLAB_SLOW_AFTER_MS } from './collab-gate.svelte';

describe('CollabGate', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('should let a document without collaboration be edited right away', () => {
		const gate = new CollabGate();

		expect(gate.canEdit(true)).toBe(true);
		expect(gate.canEdit(false)).toBe(false);
		expect(gate.notice).toBeNull();
	});

	it('should hold a collaborative document read-only until the first sync', () => {
		const gate = new CollabGate();

		gate.start();
		expect(gate.canEdit(true)).toBe(false);
		expect(gate.locked).toBe(true);
		// Still coming up, not shut: the toolbar stays in place, only inert.
		expect(gate.closed).toBe(false);

		gate.synced();
		expect(gate.canEdit(true)).toBe(true);
		expect(gate.locked).toBe(false);
		expect(gate.canEdit(false)).toBe(false);
	});

	it('should say so when the connection takes long, and stop saying so once it stands', () => {
		const gate = new CollabGate();
		gate.start();

		vi.advanceTimersByTime(COLLAB_SLOW_AFTER_MS - 1);
		expect(gate.notice).toBeNull();
		vi.advanceTimersByTime(1);
		expect(gate.notice).toBe('slow');
		expect(gate.canEdit(true)).toBe(false);

		gate.synced();
		expect(gate.notice).toBeNull();
	});

	it('should not report a slow connection after a quick sync', () => {
		const gate = new CollabGate();
		gate.start();
		gate.synced();

		vi.advanceTimersByTime(COLLAB_SLOW_AFTER_MS * 2);

		expect(gate.notice).toBeNull();
	});

	it.each([
		['a failed setup', (gate: CollabGate) => gate.failed(), 'failed'],
		['a refused connection', (gate: CollabGate) => gate.denied(), null],
	] as const)('should stay read-only for good after %s', (_label, end, notice) => {
		const gate = new CollabGate();
		gate.start();

		end(gate);
		vi.advanceTimersByTime(COLLAB_SLOW_AFTER_MS * 2);

		expect(gate.canEdit(true)).toBe(false);
		expect(gate.locked).toBe(true);
		expect(gate.closed).toBe(true);
		// The refusal has its own banner (ConnectionStatus); this notice is for the rest.
		expect(gate.notice).toBe(notice);
		// A late sync event must not reopen an editor that was shut for good.
		gate.synced();
		expect(gate.canEdit(true)).toBe(false);
	});

	it('should stop its timer when the editor goes away', () => {
		const gate = new CollabGate();
		gate.start();

		gate.dispose();
		vi.advanceTimersByTime(COLLAB_SLOW_AFTER_MS * 2);

		expect(gate.notice).toBeNull();
	});
});
