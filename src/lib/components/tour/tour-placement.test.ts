import { describe, expect, it } from 'vitest';
import { placeTourCard, visibleBox } from './tour-placement';

const desktop = { width: 1440, height: 900 };
const card = { width: 360, height: 200 };

describe('tour-placement — visibleBox', () => {
	it('should clip a box to the viewport', () => {
		const box = visibleBox({ top: -20, left: 1400, width: 100, height: 60 }, desktop);

		expect(box).toEqual({ top: 0, left: 1400, width: 40, height: 40 });
	});

	it('should report nothing for a box that is off screen', () => {
		expect(visibleBox({ top: 0, left: -300, width: 260, height: 900 }, desktop)).toBeNull();
		expect(visibleBox({ top: 0, left: 0, width: 0, height: 0 }, desktop)).toBeNull();
	});
});

describe('tour-placement — placeTourCard', () => {
	it('should dock to the bottom on narrow viewports, with or without an anchor', () => {
		const phone = { width: 375, height: 800 };

		expect(placeTourCard(null, phone, card)).toEqual({ mode: 'docked' });
		expect(placeTourCard({ top: 0, left: 100, width: 44, height: 44 }, phone, card)).toEqual({
			mode: 'docked',
		});
	});

	it('should centre the card when there is no anchor', () => {
		expect(placeTourCard(null, desktop, card)).toEqual({ mode: 'centered' });
	});

	it('should sit below an anchor in the top bar, aligned to its left edge', () => {
		const search = { top: 8, left: 485, width: 320, height: 32 };

		expect(placeTourCard(search, desktop, card)).toEqual({
			mode: 'anchored',
			top: 52,
			left: 485,
		});
	});

	it('should keep the card inside the viewport for an anchor at the right edge', () => {
		const avatar = { top: 8, left: 1388, width: 36, height: 36 };

		expect(placeTourCard(avatar, desktop, card)).toEqual({
			mode: 'anchored',
			top: 56,
			left: 1068,
		});
	});

	it('should move beside an anchor that fills the full height', () => {
		const sidebar = { top: 48, left: 0, width: 260, height: 852 };

		expect(placeTourCard(sidebar, desktop, card)).toEqual({
			mode: 'anchored',
			top: 48,
			left: 272,
		});
	});

	it('should go above an anchor near the bottom edge', () => {
		const footer = { top: 850, left: 600, width: 100, height: 40 };

		expect(placeTourCard(footer, desktop, card)).toEqual({
			mode: 'anchored',
			top: 638,
			left: 600,
		});
	});

	it('should fall back to the centre when no side has room', () => {
		const everything = { top: 0, left: 0, width: 1440, height: 900 };

		expect(placeTourCard(everything, desktop, card)).toEqual({ mode: 'centered' });
	});
});
