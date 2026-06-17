import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:9025';
const TEST_EMAIL = process.env.E2E_TEST_EMAIL ?? 'e2e@example.com';

/**
 * F-18-008: a fresh address per login. The magic-link endpoint rate-limits to
 * 3 requests per email per 10 minutes — when every test reused `e2e@example.com`,
 * the 4th sign-in within the window was rejected (429), the success message never
 * appeared, and ~12 tests timed out. Each unique address resolves to a brand-new
 * user; the login helpers transparently complete onboarding. Use the stable
 * `TEST_EMAIL` only for the shared, once-per-suite session in global-setup.
 */
export function uniqueTestEmail(): string {
	return `e2e-${randomUUID()}@example.com`;
}

/**
 * Submits the magic-link login form without following the link.
 * Use when you need the token separately (e.g. single-use test).
 *
 * F-13-003: Selectors are pinned to `data-testid` attributes
 * (login-email, login-submit) rather than role+name regex — the prior
 * `getByRole('button', { name: /sign in|continue|send/i })` matched both
 * the submit button ("Sign in") AND the passkey button ("Continue with a
 * passkey"), causing a strict-mode violation that broke the entire
 * E2E suite. Test IDs are also stable against i18n string changes.
 */
export async function requestMagicLink(page: Page, email = uniqueTestEmail()): Promise<void> {
	await page.goto('/login');
	await page.getByTestId('login-email').fill(email);
	await page.getByTestId('login-submit').click();
	// `data-testid="login-success"` is pinned to the success-message div in
	// src/routes/(auth)/login/+page.svelte. Stable against i18n changes.
	await page.getByTestId('login-success').waitFor({ state: 'visible', timeout: 10_000 });
}

/**
 * Sends a magic link request for the test email and follows the link.
 * After this call the page is authenticated and on /home.
 *
 * If the magic link resolves to a brand-new user (empty DB on CI / first
 * test run) the (app) layout redirects to /onboarding. The helper detects
 * that, fills the workspace name, then skips collection + invite steps
 * so the final URL is always /home — keeps the helper contract intact for
 * tests that `test.use({ storageState: ... })` and immediately navigate
 * to /home.
 */
export async function loginViamagicLink(page: Page, email = uniqueTestEmail()): Promise<void> {
	await requestMagicLink(page, email);

	const token = await extractMagicLinkToken(email);
	if (!token) throw new Error(`Could not extract magic link token for ${email} from Mailpit`);

	await page.goto(`/verify?token=${token}`);
	await page.waitForURL(/\/(home|onboarding)/, { timeout: 15_000 });

	if (new URL(page.url()).pathname.startsWith('/onboarding')) {
		await completeOnboarding(page);
	}
}

/**
 * Submits the first onboarding step (workspace name) and waits for the
 * automatic redirect to /home. The onboarding page's `load` redirects to
 * /home as soon as `user.teamId` is set — which the createTeam action
 * populates — so steps 2 (collection) and 3 (invite) are skipped server-side
 * for users who never see them. Helper mirrors that production behaviour.
 */
async function completeOnboarding(page: Page): Promise<void> {
	await page.locator('input[name="teamName"]').fill('E2E Test Workspace');
	await page.locator('form[action="?/createTeam"] button[type="submit"]').click();
	await page.waitForURL('**/home', { timeout: 15_000 });
}

/**
 * Fetches the most recent magic-link token for the given email from Mailpit.
 * Returns null if Mailpit is unreachable or no matching message is found.
 */
export async function extractMagicLinkToken(email: string): Promise<string | null> {
	// Small delay to let the email queue process
	await new Promise((r) => setTimeout(r, 1500));

	let res: Response;
	try {
		// Larger window than the message count we expect in flight: with a unique
		// address per test (F-18-008) the target mail must be found among recent
		// messages even when several workers send concurrently.
		res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=50`);
	} catch {
		return null;
	}
	if (!res.ok) return null;

	const data = (await res.json()) as {
		messages: Array<{ ID: string; To: Array<{ Address: string }>; Subject: string }>;
	};

	const msg = data.messages.find((m) =>
		m.To.some((t) => t.Address.toLowerCase() === email.toLowerCase())
	);
	if (!msg) return null;

	const body = await fetch(`${MAILPIT_URL}/api/v1/message/${msg.ID}`);
	const bodyData = (await body.json()) as { Text?: string; HTML?: string };
	const text = bodyData.Text ?? bodyData.HTML ?? '';

	const match = text.match(/\/verify\?token=([a-f0-9]{64})/);
	return match?.[1] ?? null;
}

/**
 * Logs out by POSTing the logout form action. Logout is intentionally POST-only
 * (CSRF-safe) — a GET to `/logout` merely redirects to `/login` WITHOUT clearing
 * the session, so tests must submit the form to actually log out.
 */
export async function logout(page: Page): Promise<void> {
	await page.evaluate(async () => {
		await fetch('/logout', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: '',
		});
	});
}

export { TEST_EMAIL };
