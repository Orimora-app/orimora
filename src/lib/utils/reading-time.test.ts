import { describe, expect, it } from 'vitest';
import {
	countWords,
	estimateReadingMinutes,
	formatReadingTimeLabel,
	DEFAULT_READING_WPM,
} from './reading-time';

describe('reading-time', () => {
	it('countWords', () => {
		expect(countWords('')).toBe(0);
		expect(countWords('   ')).toBe(0);
		expect(countWords('one two three')).toBe(3);
	});

	it('estimateReadingMinutes', () => {
		expect(estimateReadingMinutes('', DEFAULT_READING_WPM)).toBe(0);
		expect(estimateReadingMinutes('hello', DEFAULT_READING_WPM)).toBe(1);
		const twoHundred = Array.from({ length: 200 }, () => 'w').join(' ');
		expect(estimateReadingMinutes(twoHundred, DEFAULT_READING_WPM)).toBe(1);
		const twoHundredOne = twoHundred + ' x';
		expect(estimateReadingMinutes(twoHundredOne, DEFAULT_READING_WPM)).toBe(2);
	});

	it('formatReadingTimeLabel', () => {
		expect(formatReadingTimeLabel('')).toBeNull();
		expect(formatReadingTimeLabel('a')).toBe('~1 min read');
		expect(formatReadingTimeLabel(Array.from({ length: 400 }, () => 'w').join(' '))).toBe(
			'~2 min read'
		);
	});
});
