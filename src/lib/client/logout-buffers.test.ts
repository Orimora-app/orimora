// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const buffers = vi.hoisted(() => ({
	hasUnsentChangesOnDevice: vi.fn(async () => false),
	deleteAllBuffersOnDevice: vi.fn(async () => {}),
}));
vi.mock('#lib/components/editor/local-buffer/local-buffer.ts', () => buffers);

import { installLogoutBufferCleanup } from './logout-buffers';

/** Forms sent with `submit()`; jsdom does not navigate. */
const sent: HTMLFormElement[] = [];

function logoutForm(action = '/logout') {
	const form = document.createElement('form');
	form.method = 'POST';
	form.action = action;
	document.body.append(form);
	return form;
}

const submit = (form: HTMLFormElement, submitter?: HTMLElement) => {
	const event = new SubmitEvent('submit', {
		cancelable: true,
		bubbles: true,
		submitter: submitter ?? null,
	});
	form.dispatchEvent(event);
	return event;
};

const settle = () => new Promise((r) => setTimeout(r, 0));

const hiddenForms = () => [...document.querySelectorAll('form')].filter((f) => f.hidden);

describe('logout clears the local buffers', () => {
	beforeAll(() => installLogoutBufferCleanup());

	beforeEach(() => {
		vi.clearAllMocks();
		buffers.hasUnsentChangesOnDevice.mockResolvedValue(false);
		buffers.deleteAllBuffersOnDevice.mockResolvedValue(undefined);
		sent.length = 0;
		vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
			this: HTMLFormElement
		) {
			sent.push(this);
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		for (const form of document.querySelectorAll('form')) form.remove();
	});

	it('should clear the buffers, then log out with a copy of the form', async () => {
		const form = logoutForm();

		expect(submit(form).defaultPrevented).toBe(true);
		await settle();

		expect(buffers.deleteAllBuffersOnDevice).toHaveBeenCalledTimes(1);
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toBe(form);
		expect(sent[0]!.isConnected).toBe(true);
		expect(new URL(sent[0]!.action).pathname).toBe('/logout');
		expect(sent[0]!.method).toBe('post');
	});

	it('should stay signed in when the user cancels over unsent changes', async () => {
		buffers.hasUnsentChangesOnDevice.mockResolvedValue(true);
		vi.spyOn(window, 'confirm').mockReturnValue(false);
		const form = logoutForm();

		submit(form);
		await settle();

		expect(buffers.deleteAllBuffersOnDevice).not.toHaveBeenCalled();
		expect(sent).toHaveLength(0);
		expect(hiddenForms()).toHaveLength(0);
	});

	it('should clear and log out when the user confirms', async () => {
		buffers.hasUnsentChangesOnDevice.mockResolvedValue(true);
		vi.spyOn(window, 'confirm').mockReturnValue(true);
		const form = logoutForm();

		submit(form);
		await settle();

		expect(buffers.deleteAllBuffersOnDevice).toHaveBeenCalled();
		expect(sent).toHaveLength(1);
	});

	it('should still log out when the check fails', async () => {
		buffers.hasUnsentChangesOnDevice.mockRejectedValue(new Error('IndexedDB blocked'));
		const form = logoutForm();

		submit(form);
		await settle();

		expect(sent).toHaveLength(1);
	});

	it('should leave other forms alone', () => {
		const form = logoutForm('/settings');

		expect(submit(form).defaultPrevented).toBe(false);
		expect(buffers.hasUnsentChangesOnDevice).not.toHaveBeenCalled();
	});

	it('should check again on a second logout when the first did not leave the page', async () => {
		const form = logoutForm();

		submit(form);
		await settle();
		submit(form);
		await settle();

		expect(buffers.hasUnsentChangesOnDevice).toHaveBeenCalledTimes(2);
		expect(buffers.deleteAllBuffersOnDevice).toHaveBeenCalledTimes(2);
		expect(sent).toHaveLength(2);
	});

	it('should send the fields of the form and of the button that was used', async () => {
		const form = logoutForm();
		const field = Object.assign(document.createElement('input'), {
			type: 'hidden',
			name: 'redirectTo',
			value: '/home',
		});
		const button = Object.assign(document.createElement('button'), {
			type: 'submit',
			name: 'scope',
			value: 'all',
		});
		form.append(field, button);

		submit(form, button);
		await settle();

		const data = new FormData(sent[0]!);
		expect(data.get('redirectTo')).toBe('/home');
		expect(data.get('scope')).toBe('all');
	});

	it('should still log out when the app menu removes the form meanwhile', async () => {
		const form = logoutForm();

		submit(form);
		form.remove();
		await settle();

		expect(sent).toHaveLength(1);
		expect(sent[0]!.isConnected).toBe(true);
	});
});
