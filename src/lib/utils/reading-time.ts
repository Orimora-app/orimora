/** Typical silent reading speed (EN/DE prose), words per minute. */
export const DEFAULT_READING_WPM = 200;

/**
 * Counts whitespace-separated word tokens in plain text.
 */
export function countWords(text: string): number {
	return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Estimated reading time in whole minutes, at least 1 if there is any word.
 */
export function estimateReadingMinutes(text: string, wpm = DEFAULT_READING_WPM): number {
	const words = countWords(text);
	if (words === 0) return 0;
	return Math.max(1, Math.ceil(words / wpm));
}

/**
 * Short label for UI, or `null` if there is nothing to read.
 */
export function formatReadingTimeLabel(text: string, wpm = DEFAULT_READING_WPM): string | null {
	const m = estimateReadingMinutes(text, wpm);
	if (m === 0) return null;
	return m === 1 ? '~1 min read' : `~${m} min read`;
}
