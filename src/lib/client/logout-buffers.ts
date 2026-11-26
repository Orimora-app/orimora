/**
 * Logging out deletes this browser's local editor buffers (design v3, §6.5):
 * unsent document text must not outlive the session on a shared device.
 *
 * One capturing `submit` listener covers every logout form (app menu, invite
 * and MFA pages) without each of them knowing about the buffer. This tab's own
 * buffers go too: a logout form unloads the page, the editor's teardown never
 * runs. Buffers held by other open tabs stay until those tabs close.
 *
 * If a buffer still holds changes that never reached the server, logging out
 * would throw them away: the user is asked first and can stay signed in to let
 * them be sent (reopening the document adopts them).
 */
import { logger } from '#lib/logger.ts';
import * as m from '#lib/paraglide/messages.js';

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
			if (!isLogoutForm(form)) return;
			event.preventDefault();
			// Copied now: the app menu unmounts the form once the click is handled.
			const copy = copyOf(form, (event as SubmitEvent).submitter);
			void confirmAndClear()
				.catch((err: unknown) => {
					// Logging out must always work; a failed check does not stop it.
					logger.warn('Logout buffer check failed', { error: err });
					return true;
				})
				.then((proceed) => {
					if (proceed) copy.submit();
					else copy.remove();
				});
		},
		{ capture: true }
	);
}

/**
 * A hidden copy of the logout form (method, target, fields including the
 * button used), sent with `submit()` once the check is done. `submit()` fires
 * no submit event, so the copy is not intercepted again, and every logout
 * attempt is checked (review 2, finding 8). Re-sending the original instead
 * failed: the app menu unmounts it on the click, and a detached form does not
 * submit; Chromium also suppressed a re-sent submit on the still attached form.
 */
function copyOf(form: HTMLFormElement, submitter: HTMLElement | null): HTMLFormElement {
	const copy = document.createElement('form');
	copy.method = form.method;
	copy.action = form.action;
	copy.hidden = true;
	const fields = submitter ? new FormData(form, submitter) : new FormData(form);
	for (const [name, value] of fields) {
		if (typeof value !== 'string') continue;
		const input = document.createElement('input');
		input.type = 'hidden';
		input.name = name;
		input.value = value;
		copy.append(input);
	}
	document.body.append(copy);
	return copy;
}

async function confirmAndClear(): Promise<boolean> {
	// Loaded on demand: the buffer brings Yjs, which pages without an editor
	// should not load. A page with an editor has it loaded already, same module.
	const { hasUnsentChangesOnDevice, deleteAllBuffersOnDevice } =
		await import('#lib/components/editor/local-buffer/local-buffer.ts');
	if ((await hasUnsentChangesOnDevice()) && !window.confirm(m.logout_unsent_changes_confirm())) {
		return false;
	}
	await deleteAllBuffersOnDevice().catch((err: unknown) =>
		logger.warn('Clearing local buffers at logout failed', { error: err })
	);
	return true;
}
