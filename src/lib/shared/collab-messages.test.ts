import { describe, it, expect } from 'vitest';
import {
	COLLAB_AWARD_MESSAGE,
	COLLAB_GENERATION_MESSAGE,
	COLLAB_STORED_MESSAGE,
	parseCollabAwardMessage,
	parseCollabGenerationMessage,
	parseCollabStoredMessage,
} from './collab-messages';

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

describe('parseCollabStoredMessage', () => {
	it('should read a store confirmation with its snapshot', () => {
		const message = { type: COLLAB_STORED_MESSAGE, snapshot: 'AAA=' };

		expect(parseCollabStoredMessage(JSON.stringify(message))).toEqual(message);
	});

	it.each([
		['a confirmation without a snapshot', { type: COLLAB_STORED_MESSAGE }],
		[
			'a state vector instead of a snapshot',
			{ type: COLLAB_STORED_MESSAGE, stateVector: 'AA==' },
		],
		['another message', { type: COLLAB_AWARD_MESSAGE, snapshot: 'AAA=' }],
	])('should ignore %s', (_label, message) => {
		expect(parseCollabStoredMessage(JSON.stringify(message))).toBeNull();
	});
});

describe('parseCollabGenerationMessage', () => {
	it('should read the generation and the stored snapshot', () => {
		const message = { type: COLLAB_GENERATION_MESSAGE, generation: 'g1', snapshot: 'AAA=' };

		expect(parseCollabGenerationMessage(JSON.stringify(message))).toEqual(message);
	});

	it('should ignore a generation without a snapshot', () => {
		const message = { type: COLLAB_GENERATION_MESSAGE, generation: 'g1' };

		expect(parseCollabGenerationMessage(JSON.stringify(message))).toBeNull();
	});
});
