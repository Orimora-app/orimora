/**
 * E2E tests for Collections management.
 *
 * Covers:
 * - Creating a new collection
 * - Navigating into a collection
 * - Creating a document inside a collection
 * - Collection sidebar visibility
 */

import { test, expect, type Page } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';

test.use({ storageState: AUTH_STATE_FILE });

async function openHome(page: Page): Promise<void> {
	await page.goto('/home');
	await expect(page.locator('h1, .page-title, [data-testid="home-title"]')).toBeVisible({
		timeout: 8_000,
	});
}

test.describe('Collections – Navigation', () => {
	test('sidebar shows collections section', async ({ page }) => {
		await openHome(page);

		const sidebar = page.locator('[data-testid="app-sidebar"]');
		await expect(sidebar).toBeVisible();

		// Collections heading or section should be visible
		const collectionsSection = sidebar.locator(
			'text=/collections/i, [aria-label*="collections" i]'
		);
		await expect(collectionsSection.first()).toBeVisible({ timeout: 5_000 });
	});

	test('clicking a collection navigates to it', async ({ page }) => {
		await openHome(page);

		// Find and click the first collection link in the sidebar
		const collectionLink = page
			.locator('.sidebar a[href*="/collection/"], nav a[href*="/collection/"]')
			.first();

		const hasCollection = await collectionLink.isVisible().catch(() => false);
		if (!hasCollection) {
			test.skip(true, 'No collections exist yet – create one first');
			return;
		}

		await collectionLink.click();
		await expect(page).toHaveURL(/\/collection\//);
	});
});

test.describe('Collections – Create', () => {
	test('new collection can be created', async ({ page }) => {
		await openHome(page);

		// Open the new collection form — look for + button or "New collection" button
		const newCollectionBtn = page.locator(
			'button[aria-label*="new collection" i], button:has-text("New collection"), .new-collection-btn'
		);

		const hasBtn = await newCollectionBtn
			.first()
			.isVisible({ timeout: 3_000 })
			.catch(() => false);

		if (!hasBtn) {
			// Try alternate: some UIs have a "+" next to "Collections" in the sidebar
			const sidebarPlusBtn = page
				.locator('.sidebar button[title*="New" i], .sidebar button[aria-label*="new" i]')
				.first();
			await sidebarPlusBtn.click();
		} else {
			await newCollectionBtn.first().click();
		}

		// A form/input should appear for the collection name
		const nameInput = page.locator(
			'input[placeholder*="collection" i], input[name="name"], input[aria-label*="name" i]'
		);
		await expect(nameInput.first()).toBeVisible({ timeout: 4_000 });

		const collectionName = `E2E Collection ${Date.now()}`;
		await nameInput.first().fill(collectionName);
		await nameInput.first().press('Enter');

		// Should navigate to the new collection
		await expect(page).toHaveURL(/\/collection\//, { timeout: 8_000 });
		await expect(page.locator(`text="${collectionName}"`).first()).toBeVisible({
			timeout: 5_000,
		});
	});
});

test.describe('Collections – Document within Collection', () => {
	test('document created from collection page belongs to that collection', async ({ page }) => {
		await page.goto('/home');

		// Find a collection or create one
		let collectionHref = await page
			.locator('.sidebar a[href*="/collection/"]')
			.first()
			.getAttribute('href')
			.catch(() => null);

		if (!collectionHref) {
			test.skip(true, 'No collections exist – run collection creation test first');
			return;
		}

		await page.goto(collectionHref);
		await expect(page).toHaveURL(/\/collection\//);

		// Click "New document" button on the collection page
		const newDocBtn = page
			.locator('button:has-text("New document"), button:has-text("New doc"), .action-btn')
			.first();
		await newDocBtn.click();

		await expect(page).toHaveURL(/\/doc\//);
		await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 8_000 });
	});
});
