import { expect, type Locator, type Page } from '@playwright/test';
import { SEED_COLLECTION_NAME } from './seed';

/**
 * TD-2 shared flows for the current sidebar-tree UI. The per-collection action
 * buttons are hover-revealed (`.row-actions` is `opacity: 0` +
 * `pointer-events: none` until the row is hovered), so every interaction
 * hovers the row first.
 */

/**
 * The seed collection's sidebar row (from helpers/seed.ts). Targeted by name —
 * NOT `.first()` — because concurrently running specs create additional
 * collections that can occupy the first position mid-run.
 */
export function firstCollectionRow(page: Page): Locator {
	return page.locator('.collection-row').filter({ hasText: SEED_COLLECTION_NAME }).first();
}

/**
 * Creates a fresh document via the sidebar's "New document in <collection>"
 * button and waits for the editor to be ready. With team templates present the
 * button opens a menu instead of creating directly — then picks "Blank
 * document".
 */
export async function openNewDocument(page: Page): Promise<void> {
	await page.goto('/home');
	const row = firstCollectionRow(page);
	await expect(row).toBeVisible({ timeout: 8_000 });
	await row.hover();
	await row.locator('button[aria-label*="New document" i]').click();

	const blankItem = page.getByRole('menuitem', { name: /blank/i });
	if (await blankItem.isVisible({ timeout: 500 }).catch(() => false)) {
		await blankItem.click();
	}

	await expect(page).toHaveURL(/\/doc\//, { timeout: 8_000 });
	await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 8_000 });
	await page.locator('.ProseMirror').click();
}

/**
 * Expands the seed collection (no-op when already expanded) and returns the
 * first document row inside it.
 */
export async function expandFirstCollection(page: Page): Promise<Locator> {
	const row = firstCollectionRow(page);
	await expect(row).toBeVisible({ timeout: 8_000 });
	const toggle = row.locator('button.collection-toggle');
	if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
		await toggle.click();
	}
	return page.locator('.doc-row').first();
}

/**
 * The formatting toolbar is collapsed by default (localStorage preference) —
 * reveals it via the toggle above the editor.
 */
export async function ensureToolbarVisible(page: Page): Promise<void> {
	const toggle = page.locator('.toolbar-toggle');
	await expect(toggle).toBeVisible({ timeout: 5_000 });
	if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
		await toggle.click();
	}
	await expect(page.locator('.toolbar')).toBeVisible({ timeout: 3_000 });
}
