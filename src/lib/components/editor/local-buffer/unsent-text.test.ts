import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { unsentText } from './unsent-text';

function typedUpdates(...chunks: string[]): Uint8Array[] {
	const doc = new Y.Doc();
	const text = doc.getText('t');
	const updates: Uint8Array[] = [];
	doc.on('update', (u: Uint8Array) => updates.push(u));
	for (const chunk of chunks) text.insert(text.length, chunk);
	return updates;
}

describe('unsentText', () => {
	it('should recover the typed text in order', () => {
		expect(unsentText(typedUpdates('Hallo ', 'Welt'))).toBe('Hallo Welt');
	});

	it('should return nothing for no updates', () => {
		expect(unsentText([])).toBe('');
	});

	it('should skip updates that only delete', () => {
		const doc = new Y.Doc();
		const text = doc.getText('t');
		text.insert(0, 'abc');
		const deletes: Uint8Array[] = [];
		doc.on('update', (u: Uint8Array) => deletes.push(u));
		text.delete(0, 1);

		expect(unsentText(deletes)).toBe('');
	});
});
