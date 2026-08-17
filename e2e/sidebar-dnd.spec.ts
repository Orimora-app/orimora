/**
 * Regression tests for sidebar collection drag-and-drop (native HTML5 path).
 *
 * Bug 1 (doc-drag bubbling): a doc dragstart bubbles up to its source
 * collection <li>, and Pragmatic DnD resets its drag state in the window
 * CAPTURE phase — before the <li>'s bubble-phase drop handler runs. Dragging a
 * doc from collection B onto collection A used to move B to A's position and
 * PERSIST that order.
 *
 * Bug 2 (indicator mismatch): the drop indicator promised "insert below the
 * target", but upward drags inserted above it (target index computed before
 * the dragged id was removed).
 *
 * The native handlers accept synthetic DragEvents, so these tests drive the
 * exact event sequence a real drag produces (dragstart bubbles from the
 * grabbed element; dragover carries the pointer position for edge detection).
 */

import { test, expect, type Page } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';
import { SEED_COLLECTION_NAME } from './helpers/seed';
import { expandFirstCollection } from './helpers/workspace';

test.use({ storageState: AUTH_STATE_FILE });

const DND_NAMES = ['DnD-A', 'DnD-B', 'DnD-C'];

async function ensureDndCollections(page: Page): Promise<void> {
	const list = await page.request.get('/api/collections.list');
	const { data } = (await list.json()) as { data: Array<{ id: string; name: string }> };
	for (const name of DND_NAMES) {
		if (!data.some((c) => c.name === name)) {
			await page.request.post('/api/collections.create', { data: { name } });
		}
	}
}

/** On-screen order of the DnD-* collections. */
async function dndOrder(page: Page): Promise<string[]> {
	const names = await page.locator('.collection-name').allTextContents();
	return names.map((n) => n.trim()).filter((n) => DND_NAMES.includes(n));
}

/**
 * Dispatches the native event sequence of a collection drag: dragstart on the
 * source <li>, dragover on the target row at the given vertical position
 * (0.25 = upper half → insert above, 0.75 = lower half → insert below), drop.
 */
async function dragCollection(
	page: Page,
	sourceName: string,
	targetName: string,
	pointerFraction: number
): Promise<void> {
	await page.evaluate(
		({ sourceName, targetName, pointerFraction }) => {
			const items = Array.from(document.querySelectorAll('.collection-item'));
			const nameOf = (el: Element) =>
				el.querySelector('.collection-name')?.textContent?.trim() ?? '';
			const src = items.find((el) => nameOf(el) === sourceName);
			const tgt = items.find((el) => nameOf(el) === targetName);
			if (!src || !tgt) throw new Error('rows not found');
			const rect = tgt.querySelector('.collection-row')!.getBoundingClientRect();
			const clientY = rect.top + rect.height * pointerFraction;
			const dt = new DataTransfer();
			src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
			tgt.dispatchEvent(
				new DragEvent('dragover', {
					bubbles: true,
					cancelable: true,
					dataTransfer: dt,
					clientY,
				})
			);
			tgt.dispatchEvent(
				new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
			);
			src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
		},
		{ sourceName, targetName, pointerFraction }
	);
}

test.describe('Sidebar collection reorder (native DnD)', () => {
	test('dragging a doc across collections does NOT reorder collections', async ({ page }) => {
		await ensureDndCollections(page);
		await page.goto('/home');
		// Surface a doc row from the seed collection.
		const docRow = await expandFirstCollection(page);
		await expect(docRow).toBeVisible({ timeout: 5_000 });

		const before = await page.locator('.collection-name').allTextContents();

		// Native half of a doc drag: dragstart on the DOC ROW (bubbles to the
		// seed collection <li>), drop on another collection's <li>.
		await page.evaluate(
			({ seedName, targetName }) => {
				const items = Array.from(document.querySelectorAll('.collection-item'));
				const nameOf = (el: Element) =>
					el.querySelector('.collection-name')?.textContent?.trim() ?? '';
				const seedLi = items.find((el) => nameOf(el) === seedName);
				const targetLi = items.find((el) => nameOf(el) === targetName);
				const doc = seedLi?.querySelector('.doc-row');
				if (!seedLi || !targetLi || !doc) throw new Error('rows not found');
				const dt = new DataTransfer();
				doc.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
				targetLi.dispatchEvent(
					new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })
				);
				targetLi.dispatchEvent(
					new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
				);
				doc.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
			},
			{ seedName: SEED_COLLECTION_NAME, targetName: DND_NAMES[0] }
		);

		await page.waitForTimeout(300);
		expect(await page.locator('.collection-name').allTextContents()).toEqual(before);
	});

	test('drop in the lower half lands directly BELOW the target', async ({ page }) => {
		await ensureDndCollections(page);
		await page.goto('/home');
		await expect(
			page.locator('.collection-name', { hasText: DND_NAMES[2] }).first()
		).toBeVisible({ timeout: 8_000 });

		const before = await dndOrder(page);
		const [first, , last] = [before[0], before[1], before[2]];

		await dragCollection(page, first, last, 0.75);

		await expect
			.poll(async () => dndOrder(page))
			.toEqual([...before.filter((n) => n !== first && n !== last), last, first]);
	});

	test('drop in the upper half lands directly ABOVE the target', async ({ page }) => {
		await ensureDndCollections(page);
		await page.goto('/home');
		await expect(
			page.locator('.collection-name', { hasText: DND_NAMES[2] }).first()
		).toBeVisible({ timeout: 8_000 });

		const before = await dndOrder(page);
		const [first, , last] = [before[0], before[1], before[2]];

		await dragCollection(page, last, first, 0.25);

		await expect
			.poll(async () => dndOrder(page))
			.toEqual([last, first, ...before.filter((n) => n !== first && n !== last)]);
	});
});
