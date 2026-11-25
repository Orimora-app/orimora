import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	getMailDeliveryStatus,
	reportMailDeliveryAtStartup,
	resetMailDeliveryStatusCache,
	type MailDeliveryDeps,
} from './delivery-status';
import { logger } from '#lib/server/logger.ts';

function deps(over: Partial<MailDeliveryDeps> = {}): MailDeliveryDeps {
	return {
		configured: () => true,
		verify: vi.fn(async () => ({ ok: true as const })),
		now: () => 1_000_000,
		...over,
	};
}

describe('email/delivery-status', () => {
	beforeEach(() => {
		resetMailDeliveryStatusCache();
		vi.restoreAllMocks();
	});

	it('should report "unconfigured" without opening a connection', async () => {
		const d = deps({ configured: () => false });

		expect(await getMailDeliveryStatus(d)).toBe('unconfigured');
		expect(d.verify).not.toHaveBeenCalled();
	});

	it('should report "unreachable" when the probe fails and "ok" when it succeeds', async () => {
		const failing = deps({
			verify: vi.fn(async () => ({ ok: false as const, error: 'refused' })),
		});
		expect(await getMailDeliveryStatus(failing)).toBe('unreachable');

		resetMailDeliveryStatusCache();
		expect(await getMailDeliveryStatus(deps())).toBe('ok');
	});

	it('should reuse a probe for a minute and probe again after that', async () => {
		let now = 0;
		const d = deps({ now: () => now });

		await getMailDeliveryStatus(d);
		now = 59_000;
		await getMailDeliveryStatus(d);
		expect(d.verify).toHaveBeenCalledTimes(1);

		now = 61_000;
		await getMailDeliveryStatus(d);
		expect(d.verify).toHaveBeenCalledTimes(2);
	});

	it('should notice a recovered server once the cached failure expires', async () => {
		let now = 0;
		let up = false;
		const d = deps({
			now: () => now,
			verify: vi.fn(async () =>
				up ? { ok: true as const } : { ok: false as const, error: 'x' }
			),
		});

		expect(await getMailDeliveryStatus(d)).toBe('unreachable');
		up = true;
		now = 61_000;
		expect(await getMailDeliveryStatus(d)).toBe('ok');
	});

	it('should log a warning at startup when nothing is configured, and stay silent when mail works', async () => {
		const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
		const error = vi.spyOn(logger, 'error').mockImplementation(() => {});

		await reportMailDeliveryAtStartup(deps({ configured: () => false }));
		expect(warn).toHaveBeenCalledOnce();
		expect(String(warn.mock.calls[0]?.[0])).toContain('nobody can sign in for the first time');

		warn.mockClear();
		resetMailDeliveryStatusCache();
		await reportMailDeliveryAtStartup(deps());
		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});

	it('should log an error at startup when the configured server cannot be reached', async () => {
		const error = vi.spyOn(logger, 'error').mockImplementation(() => {});

		await reportMailDeliveryAtStartup(
			deps({ verify: vi.fn(async () => ({ ok: false as const, error: 'ECONNREFUSED' })) })
		);

		expect(error).toHaveBeenCalledOnce();
	});
});
