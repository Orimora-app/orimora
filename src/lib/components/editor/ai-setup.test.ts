import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/paraglide/messages.js', () => ({
	ai_setup_title: () => 'title',
	ai_setup_desc: () => 'desc',
	ai_setup_action: () => 'action',
}));

import { teamHasAiProvider } from './ai-setup';

function fetchReturning(status: number, body: unknown): typeof fetch {
	return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

describe('ai-setup — teamHasAiProvider', () => {
	it('should be false when the team has no provider', async () => {
		expect(await teamHasAiProvider(fetchReturning(200, { configs: [] }))).toBe(false);
	});

	it('should be true when at least one provider exists, with or without a key', async () => {
		const configs = [{ id: 'c1', provider: 'ollama', hasKey: false }];

		expect(await teamHasAiProvider(fetchReturning(200, { configs }))).toBe(true);
	});

	it('should not lock the feature when the lookup is refused', async () => {
		expect(await teamHasAiProvider(fetchReturning(403, { message: 'Forbidden' }))).toBe(true);
	});

	it('should not lock the feature when the lookup fails or answers unexpectedly', async () => {
		const failing = vi.fn(async () => {
			throw new TypeError('network down');
		}) as typeof fetch;

		expect(await teamHasAiProvider(failing)).toBe(true);
		expect(await teamHasAiProvider(fetchReturning(200, {}))).toBe(true);
	});
});
