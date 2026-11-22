/**
 * Playwright global setup — runs once before all tests.
 *
 * Performs a single magic-link login and saves the authenticated
 * browser storage state to e2e/.auth/user.json so individual test
 * files can reuse the session without repeating the full login flow.
 *
 * On an empty database this login creates the first account. The server must
 * therefore run with INITIAL_ADMIN_EMAIL set to the same address as
 * E2E_TEST_EMAIL (default e2e@example.com), and with ALLOW_REGISTRATION=true,
 * because every spec signs in with a fresh address of its own.
 */

import { chromium, type FullConfig } from '@playwright/test';
import { loginViamagicLink, TEST_EMAIL } from './helpers/auth';
import { seedWorkspace } from './helpers/seed';
import { AUTH_STATE_FILE } from './helpers/setup';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export default async function globalSetup(_config: FullConfig) {
	const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:4000';
	const browser = await chromium.launch();
	// `baseURL` must be passed to the context so that relative URLs in
	// helpers (e.g. `page.goto('/login')`) resolve against the running
	// server. Without it, Playwright treats `/login` as an invalid URL.
	const context = await browser.newContext({ baseURL });
	const page = await context.newPage();

	page.setDefaultTimeout(30_000);

	// Navigate to base URL first to set the correct origin for cookies
	await page.goto(baseURL);

	await loginViamagicLink(page, TEST_EMAIL);

	// TD-2: give the interaction specs a collection + document to act on.
	await seedWorkspace(page);

	// Save authenticated state for reuse across test files
	mkdirSync(dirname(AUTH_STATE_FILE), { recursive: true });
	await context.storageState({ path: AUTH_STATE_FILE });

	await browser.close();
}
