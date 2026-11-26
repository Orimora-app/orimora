// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

const buffers = vi.hoisted(() => ({
	hasUnsentChangesOnDevice: vi.fn(async () => false),
	deleteAllBuffersOnDevice: vi.fn(async () => {}),
}));
vi.mock('#lib/components/editor/local-buffer/local-buffer.ts', () => buffers);

import { installLogoutBufferCleanup } from './logout-buffers';

function logoutForm(action = '/logout') {
	const form = document.createElement('form');
	form.method = 'POST';
	form.action = action;
	document.body.append(form);
	const resubmit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {});
	return { form, resubmit };
}

const submit = (form: HTMLFormElement) => {
	const event = new Event('submit', { cancelable: true, bubbles: true });
	form.dispatchEvent(event);
	return event;
};

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('logout clears the local buffers', () => {
	beforeAll(() => installLogoutBufferCleanup());

	beforeEach(() => {
		vi.clearAllMocks();
		buffers.hasUnsentChangesOnDevice.mockResolvedValue(false);
		buffers.deleteAllBuffersOnDevice.mockResolvedValue(undefined);
	});

	it('should clear the buffers, then log out', async () => {
		const { form, resubmit } = logoutForm();

		expect(submit(form).defaultPrevented).toBe(true);
		await settle();

		expect(buffers.deleteAllBuffersOnDevice).toHaveBeenCalledTimes(1);
		expect(resubmit).toHaveBeenCalledTimes(1);
	});

	it('should stay signed in when the user cancels over unsent changes', async () => {
		buffers.hasUnsentChangesOnDevice.mockResolvedValue(true);
		vi.spyOn(window, 'confirm').mockReturnValue(false);
		const { form, resubmit } = logoutForm();

		submit(form);
		await settle();

		expect(buffers.deleteAllBuffersOnDevice).not.toHaveBeenCalled();
		expect(resubmit).not.toHaveBeenCalled();
	});

	it('should clear and log out when the user confirms', async () => {
		buffers.hasUnsentChangesOnDevice.mockResolvedValue(true);
		vi.spyOn(window, 'confirm').mockReturnValue(true);
		const { form, resubmit } = logoutForm();

		submit(form);
		await settle();

		expect(buffers.deleteAllBuffersOnDevice).toHaveBeenCalled();
		expect(resubmit).toHaveBeenCalled();
	});

	it('should still log out when the check fails', async () => {
		buffers.hasUnsentChangesOnDevice.mockRejectedValue(new Error('IndexedDB blocked'));
		const { form, resubmit } = logoutForm();

		submit(form);
		await settle();

		expect(resubmit).toHaveBeenCalled();
	});

	it('should leave other forms alone', () => {
		const { form } = logoutForm('/settings');

		expect(submit(form).defaultPrevented).toBe(false);
		expect(buffers.hasUnsentChangesOnDevice).not.toHaveBeenCalled();
	});
});
