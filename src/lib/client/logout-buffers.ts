/**
 * Logging out deletes this browser's local editor buffers (design v3, §6.5):
 * unsent document text must not outlive the session on a shared device.
 *
 * One capturing `submit` listener covers every logout form (app menu, invite
 * and MFA pages) without each of them knowing about the buffer. The buffer of
 * a tab that is still open is held under its lock and stays; it is deleted by
 * that tab once the server has stored everything, or kept for adoption if not.
 *
 * If a buffer still holds changes that never reached the server, logging out
 * would throw them away: the user is asked first and can stay signed in to let
 * them be sent (reopening the document adopts them).
 */
import { logger } from '#lib/logger.ts';
import * as m from '#lib/paraglide/messages.js';
import {
	deleteAllUnownedBuffers,
	hasUnownedUnsentChanges,
} from '#lib/components/editor/local-buffer/local-buffer.ts';

const CLEARED = 'buffersCleared';

function isLogoutForm(target: EventTarget | null): target is HTMLFormElement {
	return (
		target instanceof HTMLFormElement &&
		new URL(target.action, location.href).pathname === '/logout'
	);
}

export function installLogoutBufferCleanup(): void {
	document.addEventListener(
		'submit',
		(event) => {
			const form = event.target;
			if (!isLogoutForm(form) || form.dataset[CLEARED]) return;
			event.preventDefault();
			void confirmAndClear()
				.catch((err: unknown) => {
					// Logging out must always work; a failed check does not stop it.
					logger.warn('Logout buffer check failed', { error: err });
					return true;
				})
				.then((proceed) => {
					if (!proceed) return;
					form.dataset[CLEARED] = 'true';
					form.requestSubmit();
				});
		},
		{ capture: true }
	);
}

async function confirmAndClear(): Promise<boolean> {
	if ((await hasUnownedUnsentChanges()) && !window.confirm(m.logout_unsent_changes_confirm())) {
		return false;
	}
	await deleteAllUnownedBuffers().catch((err: unknown) =>
		logger.warn('Clearing local buffers at logout failed', { error: err })
	);
	return true;
}
