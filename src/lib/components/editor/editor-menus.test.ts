import { describe, it, expect } from 'vitest';
import { bubbleMenuMetaForMode, bubbleMenuOptions } from './editor-menus';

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

describe('editor-menus — bubbleMenuMetaForMode', () => {
	it('should hide the menu when the editor leaves edit mode, selection or not', () => {
		expect(bubbleMenuMetaForMode(false, 3, 9)).toBe('hide');
		expect(bubbleMenuMetaForMode(false, 3, 3)).toBe('hide');
	});

	it('should show the menu again when edit mode returns with text still selected', () => {
		expect(bubbleMenuMetaForMode(true, 3, 9)).toBe('show');
	});

	it('should keep the menu hidden in edit mode without a selection', () => {
		expect(bubbleMenuMetaForMode(true, 3, 3)).toBe('hide');
	});
});
