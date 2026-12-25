import { test, expect } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';
import { openNewDocument } from './helpers/workspace';

const TOUCH_TARGET_PX = 44;
const MOBILE_VIEWPORT = { width: 375, height: 800 };

test.use({ storageState: AUTH_STATE_FILE });

test.describe('Maintenance state at the document', () => {
	test('should show a new document as current and let its author confirm it', async ({
		page,
	}) => {
		await openNewDocument(page);
		const maintenance = page.locator('.doc-maintenance');
		await expect(maintenance.locator('.doc-maintenance__state')).toHaveText(/current/i);

		await maintenance.getByRole('button', { name: /still correct/i }).click();

		// The reason names who confirmed only after an explicit confirmation.
		await expect(maintenance).toContainText(/ by /);
		await expect(maintenance.locator('.doc-maintenance__state')).toHaveText(/current/i);
	});

	test('should point out three confirmations in a row without a change', async ({ page }) => {
		await openNewDocument(page);
		const maintenance = page.locator('.doc-maintenance');
		const confirm = maintenance.getByRole('button', { name: /still correct/i });
		const repeated = maintenance.getByText(/three times in a row/i);

		await confirm.click();
		await expect(maintenance).toContainText(/ by /);
		await expect(confirm).toBeEnabled();
		await confirm.click();
		await expect(confirm).toBeEnabled();
		await expect(repeated).toBeHidden();
		await confirm.click();

		await expect(repeated).toBeVisible();
	});

	test('should stay usable at 375 px', async ({ page }) => {
		await openNewDocument(page);
		await page.setViewportSize(MOBILE_VIEWPORT);
		const confirm = page
			.locator('.doc-maintenance')
			.getByRole('button', { name: /still correct/i });
		await expect(confirm).toBeVisible();

		const box = await confirm.boundingBox();
		const overflows = await page.evaluate(
			() => document.documentElement.scrollWidth > document.documentElement.clientWidth
		);

		expect(box?.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
		expect(box?.width).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
		expect(overflows).toBe(false);
	});
});
