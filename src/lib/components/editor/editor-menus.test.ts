import { describe, it, expect } from 'vitest';
import { bubbleMenuOptions } from './editor-menus';

describe('editor-menus — bubbleMenuOptions.shouldShow', () => {
	const { shouldShow } = bubbleMenuOptions({} as HTMLElement);

	it('should show for a text selection in an editable editor', () => {
		expect(shouldShow({ editor: { isEditable: true }, from: 3, to: 9 })).toBe(true);
	});

	it('should stay hidden for a collapsed selection', () => {
		expect(shouldShow({ editor: { isEditable: true }, from: 5, to: 5 })).toBe(false);
	});

	it('should stay hidden in reading mode even with a selection', () => {
		expect(shouldShow({ editor: { isEditable: false }, from: 3, to: 9 })).toBe(false);
	});
});
