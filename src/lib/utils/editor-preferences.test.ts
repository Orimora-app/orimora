import { describe, expect, it } from 'vitest';
import { getEditorBlockFocusHighlight } from './editor-preferences';

describe('getEditorBlockFocusHighlight', () => {
	it('defaults to true for nullish or non-object', () => {
		expect(getEditorBlockFocusHighlight(null)).toBe(true);
		expect(getEditorBlockFocusHighlight(undefined)).toBe(true);
		expect(getEditorBlockFocusHighlight('x')).toBe(true);
		expect(getEditorBlockFocusHighlight([])).toBe(true);
	});

	it('is true when key missing or not false', () => {
		expect(getEditorBlockFocusHighlight({})).toBe(true);
		expect(getEditorBlockFocusHighlight({ theme: 'dark' })).toBe(true);
		expect(getEditorBlockFocusHighlight({ editorBlockFocusHighlight: true })).toBe(true);
	});

	it('is false only when explicitly false', () => {
		expect(getEditorBlockFocusHighlight({ editorBlockFocusHighlight: false })).toBe(false);
	});
});
