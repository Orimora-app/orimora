import { describe, it, expect } from 'vitest';
import { extractMentionUserIds } from './mentions';

const UUID_A = '11111111-1111-1111-1111-111111111111';
const UUID_B = '22222222-2222-2222-2222-222222222222';

describe('extractMentionUserIds', () => {
	it('returns empty set for null / empty / invalid input', () => {
		expect(extractMentionUserIds(null).size).toBe(0);
		expect(extractMentionUserIds(undefined).size).toBe(0);
		expect(extractMentionUserIds({}).size).toBe(0);
	});

	it('collects user mention uuids, ignores doc:* mentions', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'Hi ' },
						{ type: 'mention', attrs: { id: UUID_A, label: 'Alice' } },
						{ type: 'text', text: ' and ' },
						{ type: 'mention', attrs: { id: `doc:${UUID_B}`, label: 'Some doc' } },
					],
				},
			],
		};
		const ids = extractMentionUserIds(doc);
		expect(ids.has(UUID_A)).toBe(true);
		expect(ids.has(UUID_B)).toBe(false);
		expect(ids.size).toBe(1);
	});

	it('should collect the user:<uuid> ids the editor suggestion list writes', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'mention', attrs: { id: `user:${UUID_A}`, label: 'Alice' } },
						{ type: 'mention', attrs: { id: `user:not-a-uuid`, label: 'Broken' } },
						{ type: 'mention', attrs: { id: `doc:${UUID_B}`, label: 'Some doc' } },
					],
				},
			],
		};
		expect([...extractMentionUserIds(doc)]).toEqual([UUID_A]);
	});

	it('should treat the prefixed and the bare form as the same user', () => {
		const doc = {
			type: 'doc',
			content: [
				{ type: 'mention', attrs: { id: `user:${UUID_A}` } },
				{ type: 'mention', attrs: { id: UUID_A } },
			],
		};
		expect([...extractMentionUserIds(doc)]).toEqual([UUID_A]);
	});

	it('deduplicates repeated mentions', () => {
		const doc = {
			type: 'doc',
			content: [
				{ type: 'mention', attrs: { id: UUID_A } },
				{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: UUID_A } }] },
			],
		};
		expect(extractMentionUserIds(doc).size).toBe(1);
	});

	it('handles deeply nested content without stack overflow', () => {
		let node: Record<string, unknown> = { type: 'mention', attrs: { id: UUID_A } };
		for (let i = 0; i < 500; i++) {
			node = { type: 'wrapper', content: [node] };
		}
		expect(extractMentionUserIds(node).has(UUID_A)).toBe(true);
	});
});
