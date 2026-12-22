import { describe, it, expect } from 'vitest';
import { isTextEntryTarget, resolveAppShortcut, rovingIndex } from './keyboard';

describe('keyboard — isTextEntryTarget', () => {
	it('is true for input and textarea (any case)', () => {
		expect(isTextEntryTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
		expect(isTextEntryTarget({ tagName: 'textarea' } as unknown as EventTarget)).toBe(true);
	});

	it('is true for a contenteditable element', () => {
		expect(
			isTextEntryTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)
		).toBe(true);
	});

	it('is false for a non-editable element', () => {
		expect(
			isTextEntryTarget({
				tagName: 'BUTTON',
				isContentEditable: false,
			} as unknown as EventTarget)
		).toBe(false);
		expect(isTextEntryTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
	});

	it('is false for null/non-object targets', () => {
		expect(isTextEntryTarget(null)).toBe(false);
	});
});

describe('keyboard — rovingIndex', () => {
	it('moves forward and wraps with ArrowRight/ArrowDown', () => {
		expect(rovingIndex(0, 4, 'ArrowRight')).toBe(1);
		expect(rovingIndex(3, 4, 'ArrowDown')).toBe(0);
	});

	it('moves backward and wraps with ArrowLeft/ArrowUp', () => {
		expect(rovingIndex(1, 4, 'ArrowLeft')).toBe(0);
		expect(rovingIndex(0, 4, 'ArrowUp')).toBe(3);
	});

	it('jumps to the ends with Home/End', () => {
		expect(rovingIndex(2, 4, 'Home')).toBe(0);
		expect(rovingIndex(2, 4, 'End')).toBe(3);
	});

	it('returns null for non-navigation keys', () => {
		expect(rovingIndex(0, 4, 'Enter')).toBeNull();
		expect(rovingIndex(0, 4, 'a')).toBeNull();
	});

	it('returns null for an empty list', () => {
		expect(rovingIndex(0, 0, 'ArrowRight')).toBeNull();
	});
});

describe('keyboard — resolveAppShortcut', () => {
	const key = (
		k: string,
		mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}
	) => ({
		key: k,
		metaKey: false,
		ctrlKey: false,
		altKey: false,
		...mods,
	});

	it('should toggle the palette on Mod+K even while typing', () => {
		expect(resolveAppShortcut(key('k', { metaKey: true }), true)).toBe('toggle-palette');
		expect(resolveAppShortcut(key('k', { ctrlKey: true }), false)).toBe('toggle-palette');
	});

	it('should open the palette on / and a new document on n outside text entry', () => {
		expect(resolveAppShortcut(key('/'), false)).toBe('open-palette');
		expect(resolveAppShortcut(key('n'), false)).toBe('new-document');
	});

	it('should ignore bare keys while typing', () => {
		expect(resolveAppShortcut(key('/'), true)).toBeNull();
		expect(resolveAppShortcut(key('n'), true)).toBeNull();
	});

	it('should ignore bare keys combined with a modifier', () => {
		expect(resolveAppShortcut(key('n', { metaKey: true }), false)).toBeNull();
		expect(resolveAppShortcut(key('n', { ctrlKey: true }), false)).toBeNull();
		expect(resolveAppShortcut(key('n', { altKey: true }), false)).toBeNull();
	});

	it('should not navigate on the former single-key jumps h and s', () => {
		expect(resolveAppShortcut(key('h'), false)).toBeNull();
		expect(resolveAppShortcut(key('s'), false)).toBeNull();
	});

	it('should ignore a bare k', () => {
		expect(resolveAppShortcut(key('k'), false)).toBeNull();
	});
});
