import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('$app/navigation', () => ({ invalidate: vi.fn(async () => {}) }));
vi.mock('#lib/utils/api.ts', () => ({ showGamificationToasts: vi.fn() }));

import { DocumentSave } from './documentSave.svelte';

interface SentBody {
	id: string;
	title?: string;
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

	it('sends a title still waiting in the debounce to the document it was typed in', async () => {
		const save = new DocumentSave('doc-a');
		save.queueTitle('Title of A');

		save.reset('doc-b');
		await vi.runAllTimersAsync();

		expect(sent).toEqual([{ id: 'doc-a', title: 'Title of A' }]);
	});

	it('saves the title to the current document after the switch', async () => {
		const save = new DocumentSave('doc-a');
		save.reset('doc-b');
		save.queueTitle('Title of B');
		await vi.runAllTimersAsync();

		expect(sent).toEqual([{ id: 'doc-b', title: 'Title of B' }]);
	});

	it('never sends the body: it travels over the collaboration connection', async () => {
		const save = new DocumentSave('doc-a');
		save.queueTitle('Title');
		save.forceSave('Title');
		await vi.runAllTimersAsync();

		expect(
			sent.every((body) => Object.keys(body).every((k) => k === 'id' || k === 'title'))
		).toBe(true);
	});
});
