import { test, expect } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';

test.use({ storageState: AUTH_STATE_FILE });

test.describe('Document CRUD Smoke Tests', () => {
	test('Home-Seite nach Login erreichbar', async ({ page }) => {
		await page.goto('/home');
		await expect(page.locator('h1, .page-title')).toBeVisible({ timeout: 5000 });
	});

	test('Neues Dokument erstellen via Sidebar-Button', async ({ page }) => {
		await page.goto('/home');

		// Ersten New-Doc-Button in der Sidebar klicken
		const newDocBtn = page.locator('.action-btn').first();
		await newDocBtn.click();

		// Soll zu /doc/<id> navigieren
		await expect(page).toHaveURL(/\/doc\//);
		// Editor soll sichtbar sein
		await expect(page.locator('.ProseMirror, .editor-wrapper')).toBeVisible({ timeout: 8000 });
	});

	test('Dokument-Titel kann bearbeitet werden', async ({ page }) => {
		await page.goto('/home');
		const newDocBtn = page.locator('.action-btn').first();
		await newDocBtn.click();
		await expect(page).toHaveURL(/\/doc\//);

		const titleInput = page.locator('input.doc-title-input, input[placeholder*="title" i]');
		await titleInput.fill('E2E Test Document');

		// TA-11: no fixed debounce sleep — the web-first assertion below already
		// auto-retries up to its timeout, which subsumes the autosave debounce.
		// Titel soll im Sidebar erscheinen oder in der Seite
		await expect(page.locator('text=E2E Test Document').first()).toBeVisible({ timeout: 8000 });
	});

	// F-18-003: search test creates its own seeded document so it does not
	// depend on test ordering or the "Dokument-Titel" test running first.
	test.describe('Suche', () => {
		const SEED_TITLE = `E2E-Search-Seed-${Date.now()}`;

		test.beforeAll(async ({ browser }) => {
			const page = await browser.newPage({ storageState: AUTH_STATE_FILE });
			await page.goto('/home');
			const newDocBtn = page.locator('.action-btn').first();
			await newDocBtn.click();
			await page.waitForURL(/\/doc\//);
			const titleInput = page.locator('input.doc-title-input, input[placeholder*="title" i]');
			await titleInput.fill(SEED_TITLE);
			// Wait for autosave so the title is persisted and indexed
			await page.waitForTimeout(1500);
			await page.close();
		});

		test('Suche findet ein bestehendes Dokument', async ({ page }) => {
			await page.goto(`/search?q=${encodeURIComponent(SEED_TITLE)}`);
			await expect(
				page.locator('.results, .result-item, [aria-label="Search results"]').first()
			).toBeVisible({ timeout: 8000 });
		});
	});

	test('Dokument in Trash verschieben', async ({ page }) => {
		await page.goto('/home');
		const newDocBtn = page.locator('.action-btn').first();
		await newDocBtn.click();
		await expect(page).toHaveURL(/\/doc\//);

		// Drei-Punkte-Menü in der Sidebar öffnen
		// Einfacher: direkt die Delete-Action über das Actions-Dropdown auf der Seite
		const actionsBtn = page.locator(
			'button:has-text("Actions"), .meta-btn:has-text("Actions")'
		);
		await actionsBtn.click();
		const deleteBtn = page.locator(
			'button:has-text("Delete"), [role="menuitem"]:has-text("Delete")'
		);
		await deleteBtn.click();

		// F-18-004: scope the confirm button to the open dialog to avoid matching
		// the dropdown "Delete" that was just clicked. The confirm dialog is the only
		// dialog/modal that should be open at this point.
		const confirmDialog = page.locator('dialog[open], .modal[aria-modal="true"]').first();
		await expect(confirmDialog).toBeVisible({ timeout: 3000 });
		const confirmBtn = confirmDialog
			.locator(
				'button.btn-delete, button[data-testid="confirm-delete"], button:has-text("Delete")'
			)
			.first();
		await confirmBtn.click();

		// Soll zu /home navigieren
		await expect(page).toHaveURL(/\/home/, { timeout: 8000 });
	});
});
