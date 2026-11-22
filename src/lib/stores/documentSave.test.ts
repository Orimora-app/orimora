import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ invalidate: vi.fn(async () => {}) }));
vi.mock('$lib/utils/api', () => ({ showGamificationToasts: vi.fn() }));

// The vitest setup does not compile runes in `.svelte.ts`; this class only uses
// `$state` as a plain field holder, so an identity stand-in is enough here.
vi.hoisted(() => {
	(globalThis as Record<string, unknown>).$state = <T>(value: T): T => value;
});

import { DocumentSave } from './documentSave.svelte';

interface SentBody {
	id: string;
	title?: string;
	content?: object;
	text?: string;
}

describe('DocumentSave — navigation between documents', () => {
	let sent: SentBody[];

	beforeEach(() => {
		vi.useFakeTimers();
		sent = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init: { body: string }) => {
				sent.push(JSON.parse(init.body) as SentBody);
				return { ok: true, json: async () => ({}) };
			})
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('sends a body still waiting in the debounce to the document it was typed in', async () => {
		const save = new DocumentSave('doc-a');
		save.queueContent({ type: 'doc', content: [] }, 'body of A');

		// The user opens another document before the 1 s debounce fires.
		save.reset('doc-b');
		await vi.runAllTimersAsync();

		expect(sent).toEqual([
			{ id: 'doc-a', content: { type: 'doc', content: [] }, text: 'body of A' },
		]);
		expect(sent.some((b) => b.id === 'doc-b')).toBe(false);
	});

	it('sends a title still waiting in the debounce to the document it was typed in', async () => {
		const save = new DocumentSave('doc-a');
		save.queueTitle('Title of A');

		save.reset('doc-b');
		await vi.runAllTimersAsync();

		expect(sent).toEqual([{ id: 'doc-a', title: 'Title of A' }]);
	});

	it('drops the buffer for the previous document, so a beacon cannot carry it over', () => {
		const save = new DocumentSave('doc-a');
		save.queueContent({ type: 'doc', content: [] }, 'body of A');
		save.reset('doc-b');
		expect(save.pendingContent).toBeNull();
	});

	it('saves to the current document after the switch', async () => {
		const save = new DocumentSave('doc-a');
		save.reset('doc-b');
		save.queueContent({ type: 'doc', content: [] }, 'body of B');
		await vi.runAllTimersAsync();

		expect(sent).toEqual([
			{ id: 'doc-b', content: { type: 'doc', content: [] }, text: 'body of B' },
		]);
	});
});
