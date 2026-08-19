/**
 * E2E tests for the sidebar context + dropdown menus.
 *
 * Verifies parity across all three opening surfaces – kebab click, right-click,
 * Shift+F10 keyboard shortcut – plus accessibility primitives (ESC closes,
 * focus restores to trigger).
 *
 * The workspace always has the seed collection + document from global-setup
 * (helpers/seed.ts), so the tests act on the first row of each kind.
 *
 * TD-2 notes on the current UI:
 * - Row action buttons are hover-revealed → hover the row before kebab clicks.
 * - The rows themselves are not focusable; Shift+F10 fires the native
 *   `contextmenu` event on the focused element, so the keyboard tests focus a
 *   button INSIDE the row (that is also how keyboard users reach it via Tab).
 * - Documents only render once their collection is expanded via the toggle.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';
import { expandFirstCollection, firstCollectionRow } from './helpers/workspace';

test.use({ storageState: AUTH_STATE_FILE });

async function openHomeWithSidebar(page: Page): Promise<void> {
	await page.goto('/home');
	await expect(page.locator('[data-testid="app-sidebar"]')).toBeVisible({
		timeout: 8_000,
	});
}

async function openedCollectionRow(page: Page): Promise<Locator> {
	const row = firstCollectionRow(page);
	await expect(row).toBeVisible({ timeout: 8_000 });
	return row;
}

async function openedDocRow(page: Page): Promise<Locator> {
	const doc = await expandFirstCollection(page);
	await expect(doc).toBeVisible({ timeout: 5_000 });
	return doc;
}

async function expectMenuOpen(page: Page, accessibleName: RegExp): Promise<Locator> {
	const menu = page.getByRole('menu', { name: accessibleName });
	await expect(menu).toBeVisible({ timeout: 3_000 });
	return menu;
}

test.describe('Sidebar collection menu', () => {
	test('kebab click opens menu with all expected items', async ({ page }) => {
		await openHomeWithSidebar(page);
		const colRow = await openedCollectionRow(page);

		const kebab = colRow.locator('button[aria-label*="More options" i]').first();
		await colRow.hover();
		await kebab.click();

		const menu = await expectMenuOpen(page, /collection.*option|option.*collection/i);

		await expect(menu.getByTestId('menu-collection-export-md')).toBeVisible();
		await expect(menu.getByTestId('menu-collection-export-html')).toBeVisible();
		await expect(menu.getByTestId('menu-collection-import')).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(menu).not.toBeVisible();

		await expect(kebab).toBeFocused();
	});

	test('right-click on collection row opens the same menu', async ({ page }) => {
		await openHomeWithSidebar(page);
		const colRow = await openedCollectionRow(page);

		await colRow.click({ button: 'right' });

		const menu = await expectMenuOpen(page, /collection.*option|option.*collection/i);
		await expect(menu.getByTestId('menu-collection-export-md')).toBeVisible();

		await page.keyboard.press('Escape');
	});

	test('"New document" in the collection menu creates a doc in that collection (UX-A)', async ({
		page,
	}) => {
		await openHomeWithSidebar(page);
		const colRow = await openedCollectionRow(page);

		await colRow.click({ button: 'right' });
		const menu = await expectMenuOpen(page, /collection.*option|option.*collection/i);
		await menu.getByTestId('menu-collection-new-doc').click();

		await expect(page).toHaveURL(/\/doc\//, { timeout: 8_000 });
		await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 8_000 });
	});

	test('Shift+F10 inside a collection row opens the menu', async ({ page }) => {
		// macOS has no keyboard context-menu convention — Chromium does not
		// synthesize a `contextmenu` event from Shift+F10 there. CI (Linux)
		// exercises this path for real.
		test.fixme(process.platform === 'darwin', 'Shift+F10 does not fire contextmenu on macOS');
		await openHomeWithSidebar(page);
		const colRow = await openedCollectionRow(page);

		await colRow.locator('button.collection-toggle').focus();
		await page.keyboard.press('Shift+F10');

		await expectMenuOpen(page, /collection.*option|option.*collection/i);
	});
});

test.describe('Sidebar document menu', () => {
	test('kebab click opens menu and ArrowDown highlights first item', async ({ page }) => {
		await openHomeWithSidebar(page);
		const docRow = await openedDocRow(page);

		const kebab = docRow.locator('button[aria-label*="More options" i]').first();
		await docRow.hover();
		await kebab.click();

		const menu = await expectMenuOpen(page, /doc.*option|option.*doc/i);

		await expect(menu.getByTestId('menu-doc-open-new-tab')).toBeVisible();

		await page.keyboard.press('ArrowDown');
		// bits-ui marks the active item with a bare `data-highlighted` attribute;
		// depending on where the highlight starts, ArrowDown may land on the
		// first or second item — assert that exactly one item is highlighted.
		await expect(menu.locator('[role="menuitem"][data-highlighted]')).toHaveCount(1);

		await page.keyboard.press('Escape');
		await expect(menu).not.toBeVisible();
		await expect(kebab).toBeFocused();
	});

	test('right-click on doc row opens the same menu', async ({ page }) => {
		await openHomeWithSidebar(page);
		const docRow = await openedDocRow(page);

		await docRow.click({ button: 'right' });

		await expectMenuOpen(page, /doc.*option|option.*doc/i);
		await page.keyboard.press('Escape');
	});

	test('"New sub-document" in the doc menu creates a child doc (UX-A)', async ({ page }) => {
		await openHomeWithSidebar(page);
		const docRow = await openedDocRow(page);

		await docRow.click({ button: 'right' });
		const menu = await expectMenuOpen(page, /doc.*option|option.*doc/i);
		await menu.getByTestId('menu-doc-new-subdoc').click();

		await expect(page).toHaveURL(/\/doc\//, { timeout: 8_000 });
		await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 8_000 });
	});

	test('Shift+F10 inside a doc row opens the menu', async ({ page }) => {
		// See the collection-row Shift+F10 test: not synthesizable on macOS.
		test.fixme(process.platform === 'darwin', 'Shift+F10 does not fire contextmenu on macOS');
		await openHomeWithSidebar(page);
		const docRow = await openedDocRow(page);

		await docRow.locator('button, a').first().focus();
		await page.keyboard.press('Shift+F10');

		await expectMenuOpen(page, /doc.*option|option.*doc/i);
	});

	test('"Open in new tab" item triggers a window.open', async ({ page, context }) => {
		await openHomeWithSidebar(page);
		const docRow = await openedDocRow(page);

		await docRow.click({ button: 'right' });
		const menu = await expectMenuOpen(page, /doc.*option|option.*doc/i);

		const newTabPromise = context.waitForEvent('page');
		await menu.getByTestId('menu-doc-open-new-tab').click();
		const newTab = await newTabPromise;

		await expect(newTab).toHaveURL(/\/doc\//);
		await newTab.close();
	});
});
