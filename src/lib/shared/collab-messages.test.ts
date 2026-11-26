import { describe, it, expect } from 'vitest';
import { COLLAB_AWARD_MESSAGE, parseCollabAwardMessage } from './collab-messages';

describe('parseCollabAwardMessage', () => {
	it('should read an award message', () => {
		const meta = { pointsAwarded: 5, streakDays: 2 };

		expect(
			parseCollabAwardMessage(JSON.stringify({ type: COLLAB_AWARD_MESSAGE, meta }))
		).toEqual({
			type: COLLAB_AWARD_MESSAGE,
			meta,
		});
	});

	it.each([
		['not JSON', 'hello'],
		['another message type', JSON.stringify({ type: 'other', meta: {} })],
		['an award without meta', JSON.stringify({ type: COLLAB_AWARD_MESSAGE })],
		['JSON null', 'null'],
		['an empty payload', ''],
	])('should ignore %s', (_label, payload) => {
		expect(parseCollabAwardMessage(payload)).toBeNull();
	});
});
