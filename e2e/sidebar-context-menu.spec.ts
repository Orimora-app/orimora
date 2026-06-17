/**
 * E2E tests for the sidebar context + dropdown menus.
 *
 * Verifies parity across all three opening surfaces – kebab click, right-click,
 * Shift+F10 keyboard shortcut – plus accessibility primitives (ESC closes,
 * focus restores to trigger).
 *
 * The tests are intentionally lenient on which collection / document is used:
 * they pick the first one that exists. Tests skip when the workspace has no
 * collections or documents yet (clean DB) instead of failing.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';

test.use({ storageState: AUTH_STATE_FILE });

async function openHomeWithSidebar(page: Page): Promise<void> {
	await page.goto('/home');
	await expect(page.locator('[data-testid="app-sidebar"]')).toBeVisible({
		timeout: 8_000,
	});
}

async function firstCollectionRow(page: Page): Promise<Locator | null> {
	const row = page.locator('.collection-row').first();
	return (await row.isVisible({ timeout: 3_000 }).catch(() => false)) ? row : null;
}

async function firstDocRow(page: Page): Promise<Locator | null> {
	// Expand first collection to surface its docs.
	const colRow = await firstCollectionRow(page);
	if (!colRow) return null;
	await colRow.click();
	const doc = page.locator('.doc-row').first();
	return (await doc.isVisible({ timeout: 3_000 }).catch(() => false)) ? doc : null;
}

async function expectMenuOpen(page: Page, accessibleName: RegExp): Promise<Locator> {
	const menu = page.getByRole('menu', { name: accessibleName });
	await expect(menu).toBeVisible({ timeout: 3_000 });
	return menu;
}

test.describe('Sidebar collection menu', () => {
	test('kebab click opens menu with all expected items', async ({ page }) => {
		await openHomeWithSidebar(page);
		const colRow = await firstCollectionRow(page);
		if (!colRow) test.skip(true, 'No collections in workspace');
		if (!colRow) return;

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
		const colRow = await firstCollectionRow(page);
		if (!colRow) test.skip(true, 'No collections in workspace');
		if (!colRow) return;

		await colRow.click({ button: 'right' });

		const menu = await expectMenuOpen(page, /collection.*option|option.*collection/i);
		await expect(menu.getByTestId('menu-collection-export-md')).toBeVisible();

		await page.keyboard.press('Escape');
	});

	test('Shift+F10 on a focused collection row opens the menu', async ({ page }) => {
		await openHomeWithSidebar(page);
		const colRow = await firstCollectionRow(page);
		if (!colRow) test.skip(true, 'No collections in workspace');
		if (!colRow) return;

		await colRow.focus();
		await page.keyboard.press('Shift+F10');

		await expectMenuOpen(page, /collection.*option|option.*collection/i);
	});
});

test.describe('Sidebar document menu', () => {
	test('kebab click opens menu and ArrowDown highlights first item', async ({ page }) => {
		await openHomeWithSidebar(page);
		const docRow = await firstDocRow(page);
		if (!docRow) test.skip(true, 'No documents in workspace');
		if (!docRow) return;

		const kebab = docRow.locator('button[aria-label*="More options" i]').first();
		await docRow.hover();
		await kebab.click();

		const menu = await expectMenuOpen(page, /doc.*option|option.*doc/i);

		await expect(menu.getByTestId('menu-doc-open-new-tab')).toBeVisible();

		await page.keyboard.press('ArrowDown');
		const firstItem = menu.getByRole('menuitem').first();
		await expect(firstItem).toHaveAttribute('data-highlighted', '');

		await page.keyboard.press('Escape');
		await expect(menu).not.toBeVisible();
		await expect(kebab).toBeFocused();
	});

	test('right-click on doc row opens the same menu', async ({ page }) => {
		await openHomeWithSidebar(page);
		const docRow = await firstDocRow(page);
		if (!docRow) test.skip(true, 'No documents in workspace');
		if (!docRow) return;

		await docRow.click({ button: 'right' });

		await expectMenuOpen(page, /doc.*option|option.*doc/i);
		await page.keyboard.press('Escape');
	});

	test('Shift+F10 on a focused doc row opens the menu', async ({ page }) => {
		await openHomeWithSidebar(page);
		const docRow = await firstDocRow(page);
		if (!docRow) test.skip(true, 'No documents in workspace');
		if (!docRow) return;

		await docRow.focus();
		await page.keyboard.press('Shift+F10');

		await expectMenuOpen(page, /doc.*option|option.*doc/i);
	});

	test('"Open in new tab" item triggers a window.open', async ({ page, context }) => {
		await openHomeWithSidebar(page);
		const docRow = await firstDocRow(page);
		if (!docRow) test.skip(true, 'No documents in workspace');
		if (!docRow) return;

		await docRow.click({ button: 'right' });
		const menu = await expectMenuOpen(page, /doc.*option|option.*doc/i);

		const newTabPromise = context.waitForEvent('page');
		await menu.getByTestId('menu-doc-open-new-tab').click();
		const newTab = await newTabPromise;

		await expect(newTab).toHaveURL(/\/doc\//);
		await newTab.close();
	});
});
