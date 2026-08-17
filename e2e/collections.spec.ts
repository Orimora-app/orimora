/**
 * E2E tests for Collections management.
 *
 * Covers (current sidebar-tree UI — there is no separate collection page any
 * more; `/collection/[id]` is a legacy redirect to search):
 * - Sidebar shows the collection tree
 * - Expanding a collection reveals its documents
 * - Creating a new collection via the sidebar inline form
 * - Creating a document inside a specific collection
 */

import { test, expect, type Page } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';
import { SEED_COLLECTION_NAME, SEED_DOCUMENT_TITLE } from './helpers/seed';
import { expandFirstCollection, firstCollectionRow } from './helpers/workspace';

test.use({ storageState: AUTH_STATE_FILE });

async function openHome(page: Page): Promise<void> {
	await page.goto('/home');
	await expect(page.locator('h1, .page-title, [data-testid="home-title"]')).toBeVisible({
		timeout: 8_000,
	});
}

test.describe('Collections – Navigation', () => {
	test('sidebar shows the seeded collection', async ({ page }) => {
		await openHome(page);

		const sidebar = page.locator('[data-testid="app-sidebar"]');
		await expect(sidebar).toBeVisible();

		await expect(
			sidebar.locator('.collection-name', { hasText: SEED_COLLECTION_NAME }).first()
		).toBeVisible({ timeout: 5_000 });
	});

	test('expanding a collection reveals its documents', async ({ page }) => {
		await openHome(page);

		const docRow = await expandFirstCollection(page);
		await expect(docRow).toBeVisible({ timeout: 5_000 });
		await expect(
			page.locator('.doc-row', { hasText: SEED_DOCUMENT_TITLE }).first()
		).toBeVisible({ timeout: 5_000 });
	});
});

test.describe('Collections – Create', () => {
	test('new collection can be created', async ({ page }) => {
		await openHome(page);

		// The sidebar has an inline "New Collection" form at the bottom
		await page.locator('button.new-collection-btn').click();

		const nameInput = page.locator('input[placeholder*="collection" i]');
		await expect(nameInput.first()).toBeVisible({ timeout: 4_000 });

		const collectionName = `E2E Collection ${Date.now()}`;
		await nameInput.first().fill(collectionName);
		await nameInput.first().press('Enter');

		// Creation stays on /home; the new collection appears in the sidebar tree.
		await expect(
			page.locator('.collection-name', { hasText: collectionName }).first()
		).toBeVisible({ timeout: 8_000 });
	});
});

test.describe('Collections – Document within Collection', () => {
	test('document created via the collection row lands in that collection', async ({ page }) => {
		await openHome(page);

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

		// The new document shows up in the (auto-expanded) collection subtree.
		const title = `E2E In-Collection ${Date.now()}`;
		await page.locator('.doc-title-input').fill(title);
		await expect(page.locator('.doc-row', { hasText: title }).first()).toBeVisible({
			timeout: 8_000,
		});
	});
});
