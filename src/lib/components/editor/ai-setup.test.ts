import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/paraglide/messages.js', () => ({
	ai_setup_title: () => 'title',
	ai_setup_desc: () => 'desc',
	ai_setup_desc_member: () => 'ask an admin',
	ai_setup_action: () => 'action',
}));

import { loadAiSetupState } from './ai-setup';

function fetchReturning(status: number, body: unknown): typeof fetch {
	return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

const USABLE = { configured: true, canManage: true };

describe('ai-setup — loadAiSetupState', () => {
	it('should report a team without a provider, and whether the user could add one', async () => {
		const admin = fetchReturning(200, { configs: [], configured: false, canManage: true });
		const member = fetchReturning(200, { configs: [], configured: false, canManage: false });

		expect(await loadAiSetupState(admin)).toEqual({ configured: false, canManage: true });
		expect(await loadAiSetupState(member)).toEqual({ configured: false, canManage: false });
	});

	it('should report a configured team even when the configs are withheld', async () => {
		const member = fetchReturning(200, { configs: [], configured: true, canManage: false });

		expect(await loadAiSetupState(member)).toEqual({ configured: true, canManage: false });
	});

	it('should not lock the feature when the lookup is refused', async () => {
		expect(await loadAiSetupState(fetchReturning(403, { message: 'Forbidden' }))).toEqual(
			USABLE
		);
	});

	it('should not lock the feature when the lookup fails or answers unexpectedly', async () => {
		const failing = vi.fn(async () => {
			throw new TypeError('network down');
		}) as typeof fetch;

		expect(await loadAiSetupState(failing)).toEqual(USABLE);
		expect(await loadAiSetupState(fetchReturning(200, {}))).toEqual(USABLE);
	});
});
