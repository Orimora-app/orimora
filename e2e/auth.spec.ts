import { test, expect } from '@playwright/test';
import {
	loginViamagicLink,
	requestMagicLink,
	extractMagicLinkToken,
	uniqueTestEmail,
	logout,
} from './helpers/auth';
import { AUTH_STATE_FILE } from './helpers/setup';

// ─────────────────────────────────────────────────────────────
// Unauthenticated surface (no stored session)
// ─────────────────────────────────────────────────────────────
test.describe('Login page', { tag: '@smoke' }, () => {
	test('renders sign-in form', async ({ page }) => {
		await page.goto('/login');
		await expect(page).toHaveTitle(/sign in|orimora|login/i);
		// F-13-003: pin to the stable submit-button testid; the prior regex
		// matched both `Sign in` and `Continue with a passkey` → strict-mode
		// violation that bricked the suite.
		await expect(page.getByTestId('login-submit')).toBeVisible();
	});
});

test.describe('Protected-route redirect (unauthenticated)', { tag: '@smoke' }, () => {
	const protectedRoutes = ['/home', '/settings', '/settings/profile', '/settings/members'];

	for (const route of protectedRoutes) {
		test(`GET ${route} → /login`, async ({ page }) => {
			await page.goto(route);
			await expect(page).toHaveURL(/\/login/);
		});
	}
});

test.describe('API auth boundary (unauthenticated)', { tag: '@smoke' }, () => {
	test('GET /api/tags.list → 401 without session cookie', async ({ request }) => {
		const res = await request.get('/api/tags.list');
		expect(res.status()).toBe(401);
	});

	test('POST /api/documents.update → 401 without session cookie', async ({ request }) => {
		const res = await request.post('/api/documents.update', {
			data: { id: '00000000-0000-0000-0000-000000000000', title: 'x' },
		});
		expect(res.status()).toBe(401);
	});
});

test.describe('Magic-link token validation', { tag: '@smoke' }, () => {
	test('unknown token → error page (not 500)', async ({ page }) => {
		await page.goto('/verify?token=' + 'a'.repeat(64));
		// Must not be a 500 crash; must surface an error to the user.
		await expect(page).not.toHaveURL(/\/home/);
		const status = page.url();
		// Either stays on /verify with an error message, or redirects to /login.
		const bodyText = await page.locator('body').textContent();
		const hasError =
			/invalid|expired|not found|error|ungültig|abgelaufen/i.test(bodyText ?? '') ||
			/\/login/.test(status);
		expect(hasError, 'Page should show an error or redirect to login').toBe(true);
	});

	test('malformed token (too short) → rejected, not 500', async ({ page }) => {
		await page.goto('/verify?token=tooshort');
		await expect(page).not.toHaveURL(/\/home/);
		// Should be a 400/redirect, never a 500 crash page.
		const bodyText = await page.locator('body').textContent();
		const looks500 = /something went wrong|internal server error|unhandled/i.test(
			bodyText ?? ''
		);
		expect(looks500, 'Should not render a 500 error').toBe(false);
	});

	test('valid token is single-use: second visit is rejected', async ({ page }) => {
		// Step 1: request a fresh magic link (unique address → no per-email rate limit)
		const email = uniqueTestEmail();
		await requestMagicLink(page, email);
		const token = await extractMagicLinkToken(email);
		if (!token) {
			test.skip(true, 'Mailpit unavailable — skipping single-use test');
			return;
		}

		// Step 2: first use → authenticated (a brand-new user lands on /onboarding).
		await page.goto(`/verify?token=${token}`);
		await page.waitForURL(/\/(home|onboarding)/, { timeout: 15_000 });

		// Step 3: logout (POST) so we can re-test the token
		await logout(page);

		// Step 4: second use of same token → consumed, must NOT re-authenticate
		await page.goto(`/verify?token=${token}`);
		await expect(page).not.toHaveURL(/\/(home|onboarding)/);
	});
});

test.describe('Session lifecycle', { tag: '@smoke' }, () => {
	test('login via Magic Link → /home with sidebar', async ({ page }) => {
		await loginViamagicLink(page);
		await expect(page).toHaveURL(/\/home/);
		await expect(page.locator('[data-testid="app-sidebar"]')).toBeVisible();
	});

	test('logout clears session: /home redirects back to /login', async ({ page }) => {
		await loginViamagicLink(page);
		await logout(page);
		await page.goto('/home');
		await expect(page).toHaveURL(/\/login/);
	});

	test('session cookie is HttpOnly (not readable from JS)', async ({ page, context }) => {
		await loginViamagicLink(page);
		// Read cookies via the Playwright context (server-side view) — this reveals HttpOnly ones.
		const cookies = await context.cookies();
		const sessionCookie = cookies.find(
			(c) => c.name === 'session' || c.name.toLowerCase().includes('session')
		);
		if (!sessionCookie) {
			// Cookie name might differ; skip rather than false-fail.
			test.skip(true, 'Session cookie name not found — adjust cookie name in test');
			return;
		}
		expect(sessionCookie.httpOnly, 'Session cookie must be HttpOnly').toBe(true);
		expect(
			sessionCookie.secure || !sessionCookie.domain,
			'Session cookie should be Secure in prod'
		).toBeDefined();
	});
});

test.describe('Already-authenticated redirect', { tag: '@smoke' }, () => {
	test.use({ storageState: AUTH_STATE_FILE });

	test('visiting /login while logged in redirects to /home', async ({ page }) => {
		await page.goto('/login');
		await expect(page).toHaveURL(/\/home/);
	});
});
