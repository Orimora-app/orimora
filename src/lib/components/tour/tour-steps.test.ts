/**
 * The tour points at elements through `data-tour` attributes. These tests read
 * the markup so that removing or renaming an anchor during a redesign fails
 * here instead of leaving a tour stop pointing at nothing.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/paraglide/messages.js', () => ({
	m: new Proxy({}, { get: (_, key) => () => String(key) }),
}));

import { TOUR_ANCHORS, TOUR_STEPS } from './tour-steps';

const MARKUP = [
	'src/routes/(app)/+layout.svelte',
	'src/routes/(app)/home/+page.svelte',
	'src/lib/components/ui/SearchTrigger.svelte',
]
	.map((file) => readFileSync(file, 'utf8'))
	.join('\n');

describe('tour-steps', () => {
	it.each(TOUR_ANCHORS)('should find the "%s" anchor in the markup', (anchor) => {
		expect(MARKUP).toContain(`data-tour="${anchor}"`);
	});

	it('should only point at declared anchors', () => {
		const used = TOUR_STEPS.map((step) => step.anchor).filter((a) => a !== null);

		expect(used.every((a) => (TOUR_ANCHORS as readonly string[]).includes(a))).toBe(true);
		expect(new Set(used).size).toBe(used.length);
	});

	it('should have unique ids and a title and body for every stop', () => {
		expect(new Set(TOUR_STEPS.map((s) => s.id)).size).toBe(TOUR_STEPS.length);
		for (const step of TOUR_STEPS) {
			expect(step.title()).not.toBe('');
			expect(step.body()).not.toBe('');
		}
	});
});
