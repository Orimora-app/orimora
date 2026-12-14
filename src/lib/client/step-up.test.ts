// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { fetchWithStepUp } from './step-up';

const json = (status: number, body: unknown): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});

const stepUpRequired = (): Response => json(403, { code: 'step_up_required' });
/** `auth.stepUpOptions` for a user without a passkey: nothing to assert with. */
const noPasskeys = (): Response => json(200, { data: { options: { challenge: 'c' } } });

describe('fetchWithStepUp', () => {
	const fetchMock = vi.fn<typeof fetch>();
	const promptMock = vi.fn<typeof window.prompt>();
	const alertMock = vi.fn<typeof window.alert>();

	beforeEach(() => {
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('prompt', promptMock);
		vi.stubGlobal('alert', alertMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetAllMocks();
	});

	it('should return the response untouched when no step-up is required', async () => {
		fetchMock.mockResolvedValueOnce(json(200, { ok: true }));

		const res = await fetchWithStepUp('/api/x', { method: 'POST' });

		expect(res.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(promptMock).not.toHaveBeenCalled();
	});

	it('should not treat an unrelated 403 as a step-up challenge', async () => {
		fetchMock.mockResolvedValueOnce(json(403, { code: 'forbidden' }));

		const res = await fetchWithStepUp('/api/x');

		expect(res.status).toBe(403);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('should retry the request after a code re-verification', async () => {
		fetchMock
			.mockResolvedValueOnce(stepUpRequired())
			.mockResolvedValueOnce(noPasskeys())
			.mockResolvedValueOnce(json(200, { data: { steppedUp: true } }))
			.mockResolvedValueOnce(json(200, { ok: true }));
		promptMock.mockReturnValueOnce(' 123456 ');

		const res = await fetchWithStepUp('/api/x', { method: 'POST' });

		expect(res.status).toBe(200);
		expect(promptMock).toHaveBeenCalledWith(m.stepup_prompt_code());
		const [, verifyInit] = fetchMock.mock.calls[2] ?? [];
		expect(verifyInit?.body).toBe(JSON.stringify({ code: '123456' }));
	});

	it('should hand back the 403 when the user cancels the prompt', async () => {
		fetchMock.mockResolvedValueOnce(stepUpRequired()).mockResolvedValueOnce(noPasskeys());
		promptMock.mockReturnValueOnce(null);

		const res = await fetchWithStepUp('/api/x');

		expect(res.status).toBe(403);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(alertMock).not.toHaveBeenCalled();
	});

	it('should show the localised message for a wrong code', async () => {
		fetchMock
			.mockResolvedValueOnce(stepUpRequired())
			.mockResolvedValueOnce(noPasskeys())
			.mockResolvedValueOnce(json(400, { error: 'Invalid code' }));
		promptMock.mockReturnValueOnce('000000');

		const res = await fetchWithStepUp('/api/x');

		expect(res.status).toBe(403);
		expect(alertMock).toHaveBeenCalledWith(m.stepup_code_failed());
	});

	it('should show the rate-limit message on 429', async () => {
		fetchMock
			.mockResolvedValueOnce(stepUpRequired())
			.mockResolvedValueOnce(noPasskeys())
			.mockResolvedValueOnce(json(429, { error: 'Too many attempts' }));
		promptMock.mockReturnValueOnce('000000');

		await fetchWithStepUp('/api/x');

		expect(alertMock).toHaveBeenCalledWith(m.stepup_rate_limited());
	});
});
