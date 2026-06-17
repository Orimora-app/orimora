import { test, expect } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';

test.use({ storageState: AUTH_STATE_FILE });

test.describe('Settings Smoke Tests', () => {
	test('Settings redirects to profile', async ({ page }) => {
		await page.goto('/settings');
		await page.waitForURL('**/settings/profile');
		await expect(page.locator('h1')).toContainText('Profile');
	});

	// F-18-002: capture the original name before the test mutates it and restore
	// it afterwards so the E2E suite is self-cleaning (idempotent re-runs, no
	// silent drift of the seeded admin profile across CI runs).
	test.describe('Profile mutation', () => {
		let originalName = '';

		test('Profile name can be updated', async ({ page }) => {
			await page.goto('/settings/profile');
			const nameInput = page.locator('input[name="name"]').first();
			await expect(nameInput).toBeVisible();

			originalName = (await nameInput.inputValue()) ?? '';

			await nameInput.fill('E2E Test User');
			await page.locator('button[type="submit"]:has-text("Save")').first().click();

			// F-18-002: stable testid selector replaces the i18n-fragile
			// `text=Profile saved` match — the message renders in the user's
			// locale so the previous selector silently broke on de/en switches.
			await expect(page.locator('[data-testid="profile-save-success"]')).toBeVisible({
				timeout: 5000,
			});
		});

		test.afterAll(async ({ browser }) => {
			// Skip restore if the test failed before we captured anything — there
			// is nothing meaningful to roll back to.
			if (!originalName) return;
			const ctx = await browser.newContext({ storageState: AUTH_STATE_FILE });
			const page = await ctx.newPage();
			try {
				await page.goto('/settings/profile');
				const nameInput = page.locator('input[name="name"]').first();
				await nameInput.fill(originalName);
				await page.locator('button[type="submit"]:has-text("Save")').first().click();
				await page
					.locator('[data-testid="profile-save-success"]')
					.waitFor({ timeout: 5000 })
					.catch(() => {});
			} finally {
				await ctx.close();
			}
		});
	});

	test('Members page shows team members', async ({ page }) => {
		await page.goto('/settings/members');
		const memberList = page.locator('.member-list .member-row, .member-row');
		await expect(memberList.first()).toBeVisible({ timeout: 5000 });
	});

	test('Notifications page is accessible', async ({ page }) => {
		await page.goto('/settings/notifications');
		await expect(page.locator('h1')).toContainText('Notifications');
	});

	test('Developers page is accessible', async ({ page }) => {
		await page.goto('/settings/developers');
		await expect(page.locator('h1')).toContainText('API & Webhooks');
	});

	test('Settings navigation is visible on desktop', async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto('/settings/profile');
		const nav = page.locator('.settings-nav');
		await expect(nav).toBeVisible();
		await expect(nav.locator('a:has-text("Profile")')).toBeVisible();
		await expect(nav.locator('a:has-text("Notifications")')).toBeVisible();
		await expect(nav.locator('a:has-text("Members")')).toBeVisible();
	});
});
