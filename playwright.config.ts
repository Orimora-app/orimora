import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright E2E Configuration.
 *
 * LOCAL:  yarn dev must already be running before `yarn test:e2e`
 * CI:     set USE_WEBSERVER=true to let Playwright start the server automatically
 *
 * Auth state is established once in global-setup.ts (magic-link login) and
 * reused by individual test files via `test.use({ storageState: AUTH_STATE_FILE })`.
 */
export default defineConfig({
	testDir: './e2e',
	globalSetup: './e2e/global-setup.ts',
	timeout: 30_000,
	retries: process.env.CI ? 2 : 0,
	workers: process.env.CI ? 1 : undefined,
	reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
	use: {
		baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:4000',
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
		video: 'retain-on-failure',
	},
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'] },
		},
		// F-18-007: mobile-chrome project runs all specs against a Pixel 5 viewport,
		// doubling CI time without any mobile-specific assertions (no hamburger,
		// touch-target, or swipe tests). Disabled until e2e/mobile.spec.ts exists
		// with responsive-specific assertions and testMatch restricts the project.
		//
		// To re-enable: uncomment the block below and create e2e/mobile.spec.ts.
		//
		// {
		//   name: 'mobile-chrome',
		//   testMatch: /mobile\.spec\.ts/,
		//   use: { ...devices['Pixel 5'] },
		// },
	],
	// Start dev server automatically in CI
	webServer: process.env.USE_WEBSERVER
		? {
				command: 'yarn dev',
				url: 'http://localhost:4000',
				reuseExistingServer: true,
				timeout: 60_000,
			}
		: undefined,
});
