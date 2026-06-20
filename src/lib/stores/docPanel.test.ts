import { describe, it, expect } from 'vitest';
import { isPanelView, resolveInitialPanelTab, PANEL_VIEWS } from './docPanel';

describe('docPanel — isPanelView', () => {
	it('accepts every known view', () => {
		for (const v of PANEL_VIEWS) expect(isPanelView(v)).toBe(true);
	});

	it('rejects unknown / non-string values', () => {
		expect(isPanelView('nope')).toBe(false);
		expect(isPanelView(null)).toBe(false);
		expect(isPanelView(undefined)).toBe(false);
		expect(isPanelView(3)).toBe(false);
		expect(isPanelView({})).toBe(false);
	});
});

describe('docPanel — resolveInitialPanelTab', () => {
	it('opens the persisted tab on desktop', () => {
		expect(resolveInitialPanelTab('comments', true)).toBe('comments');
		expect(resolveInitialPanelTab('ai', true)).toBe('ai');
	});

	it('stays closed on non-desktop regardless of the stored tab', () => {
		expect(resolveInitialPanelTab('comments', false)).toBe(null);
		expect(resolveInitialPanelTab('ai', false)).toBe(null);
	});

	it('stays closed when the stored value is missing or invalid', () => {
		expect(resolveInitialPanelTab(null, true)).toBe(null);
		expect(resolveInitialPanelTab(undefined, true)).toBe(null);
		expect(resolveInitialPanelTab('garbage', true)).toBe(null);
	});
});
