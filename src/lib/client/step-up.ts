/**
 * Client helper for step-up auth (E2.6).
 *
 * Wraps a fetch: if the response is a `403 step_up_required`, re-verify a factor
 * and retry the original request once. A **passkey** is preferred when the user
 * has one (this is the only factor a passkey-only user has); otherwise we prompt
 * for a current TOTP/backup code. Returns the final Response. A richer modal can
 * replace the native prompt later without changing call sites.
 */
export async function fetchWithStepUp(
	input: RequestInfo | URL,
	init?: RequestInit
): Promise<Response> {
	const res = await fetch(input, init);
	if (res.status !== 403) return res;

	const body = (await res
		.clone()
		.json()
		.catch(() => ({}))) as { code?: string };
	if (body?.code !== 'step_up_required') return res;

	if (!(await reverifyStepUp())) return res;
	return fetch(input, init);
}

/**
 * Re-verify a step-up factor and stamp the step-up cookie. Prefers a passkey
 * when the signed-in user has one (the only factor a passkey-only user has),
 * otherwise prompts for a current TOTP/backup code. Returns true once the
 * step-up cookie is set; false if the user cancels or verification fails.
 *
 * Shared by `fetchWithStepUp` and the form-action call sites (identity, groups,
 * developers) so every path is passkey-aware.
 */
export async function reverifyStepUp(): Promise<boolean> {
	if (await tryPasskeyStepUp()) return true;

	const code = window.prompt(
		'This is a sensitive action. Enter a code from your authenticator app (or a backup code):'
	);
	if (!code?.trim()) return false;

	const stepUp = await fetch('/api/auth.stepUp', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ code: code.trim() }),
	});
	if (!stepUp.ok) {
		const err = (await stepUp.json().catch(() => ({}))) as { error?: string };
		window.alert(err.error ?? 'Verification failed.');
		return false;
	}
	return true;
}

/**
 * Attempt a passkey step-up. Returns true only on a verified assertion. Returns
 * false (so the caller falls back to a code prompt) when the user has no
 * passkey, cancels the prompt, or verification fails. Exported for inline
 * step-up forms (identity, developers) that supply their own code input and
 * only need a "Use a passkey" affordance.
 */
export async function passkeyStepUp(): Promise<boolean> {
	return tryPasskeyStepUp();
}

async function tryPasskeyStepUp(): Promise<boolean> {
	try {
		const optRes = await fetch('/api/auth.stepUpOptions', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{}',
		});
		if (!optRes.ok) return false;

		const { data } = (await optRes.json()) as {
			data: { options: { challenge: string; allowCredentials?: unknown[] } };
		};
		// No registered passkeys → skip straight to the code prompt.
		if (!data.options.allowCredentials?.length) return false;

		const { startAuthentication } = await import('@simplewebauthn/browser');
		const response = await startAuthentication({
			optionsJSON: data.options as Parameters<typeof startAuthentication>[0]['optionsJSON'],
		});

		const verify = await fetch('/api/auth.stepUp', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ passkey: response, challenge: data.options.challenge }),
		});
		return verify.ok;
	} catch {
		// NotAllowedError (user cancelled), no authenticator, etc. — fall back.
		return false;
	}
}
