import { describe, it, expect, beforeEach } from 'vitest';
import { collabAuthorHooks, forgetAuthors, restoreAuthors, takeAuthors } from './collab-authors';

const change = (documentName: string, context: unknown) =>
	collabAuthorHooks.onChange({ documentName, context } as never);

describe('collab authors', () => {
	const doc = 'doc-a';

	beforeEach(() => {
		forgetAuthors(doc);
		forgetAuthors('doc-b');
	});

	it('should collect the users whose updates arrived, the latest last', async () => {
		await change(doc, { user: { id: 'u1' } });
		await change(doc, { user: { id: 'u2' } });
		await change(doc, { user: { id: 'u1' } });

		expect(takeAuthors(doc)).toEqual(['u2', 'u1']);
	});

	it('should start a new window after taking the authors', async () => {
		await change(doc, { user: { id: 'u1' } });
		takeAuthors(doc);

		expect(takeAuthors(doc)).toEqual([]);
	});

	it('should not count updates without a user, such as the port or the server', async () => {
		await change(doc, {});
		await change(doc, undefined);

		expect(takeAuthors(doc)).toEqual([]);
	});

	it('should keep documents apart', async () => {
		await change(doc, { user: { id: 'u1' } });
		await change('doc-b', { user: { id: 'u2' } });

		expect(takeAuthors(doc)).toEqual(['u1']);
		expect(takeAuthors('doc-b')).toEqual(['u2']);
	});

	it('should put taken authors back in front of newer ones when a store fails', async () => {
		await change(doc, { user: { id: 'u1' } });
		const taken = takeAuthors(doc);
		await change(doc, { user: { id: 'u2' } });

		restoreAuthors(doc, taken);

		expect(takeAuthors(doc)).toEqual(['u1', 'u2']);
	});

	it('should drop the authors of an unloaded document', async () => {
		await change(doc, { user: { id: 'u1' } });

		await collabAuthorHooks.afterUnloadDocument({ documentName: doc } as never);

		expect(takeAuthors(doc)).toEqual([]);
	});
});
