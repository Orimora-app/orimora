/**
 * Client calls for managing the signed-in user's passkeys (settings → security).
 *
 * Adding and removing a passkey are step-up gated on the server (A3-M-6), so
 * every call goes through `fetchWithStepUp`: the user re-verifies an existing
 * factor and the request is retried. Failures come back as a localised message
 * for the page to show.
 */
import * as m from '#lib/paraglide/messages.js';
import { fetchWithStepUp } from '#lib/client/step-up.ts';

/** `message: null` means the user dismissed the browser prompt: nothing to show. */
export type PasskeyResult = { ok: true } | { ok: false; message: string | null };

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * A 403 `step_up_required` that survives `fetchWithStepUp` means the user could
 * not re-verify an existing factor; anything else gets the action's own message.
 */
async function failure(res: Response, fallback: string): Promise<PasskeyResult> {
	const body = (await res
		.clone()
		.json()
		.catch(() => ({}))) as { code?: string };
	return {
		ok: false,
		message:
			body.code === 'step_up_required'
				? m.settings_security_passkey_reverify_failed()
				: fallback,
	};
}

export async function registerPasskey(name: string): Promise<PasskeyResult> {
	try {
		const { startRegistration } = await import('@simplewebauthn/browser');

		const optRes = await fetchWithStepUp('/api/passkeys.registrationOptions', {
			method: 'POST',
		});
		if (!optRes.ok) return await failure(optRes, m.settings_security_passkey_register_failed());
		const { data } = (await optRes.json()) as {
			data: { options: Parameters<typeof startRegistration>[0]['optionsJSON'] };
		};

		const response = await startRegistration({ optionsJSON: data.options });

		const verifyRes = await fetchWithStepUp('/api/passkeys.register', {
			method: 'POST',
			headers: JSON_HEADERS,
			body: JSON.stringify({ response, name: name.trim() || undefined }),
		});
		if (!verifyRes.ok) {
			return await failure(verifyRes, m.settings_security_passkey_register_failed());
		}
		return { ok: true };
	} catch (err) {
		const dismissed = err instanceof Error && err.name === 'NotAllowedError';
		return {
			ok: false,
			message: dismissed ? null : m.settings_security_passkey_register_failed(),
		};
	}
}

export async function deletePasskey(id: string): Promise<PasskeyResult> {
	const res = await fetchWithStepUp('/api/passkeys.delete', {
		method: 'POST',
		headers: JSON_HEADERS,
		body: JSON.stringify({ id }),
	});
	if (!res.ok) return await failure(res, m.settings_security_passkey_delete_failed());
	return { ok: true };
}
