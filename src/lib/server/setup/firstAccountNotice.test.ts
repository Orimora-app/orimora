import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/auth/account-creation.ts', () => ({ getFirstAccountMode: vi.fn() }));

import { reportFirstAccountAtStartup } from './firstAccountNotice';
import { getFirstAccountMode } from '#lib/server/auth/account-creation.ts';
import { logger } from '#lib/server/logger.ts';

const db = {} as Parameters<typeof reportFirstAccountAtStartup>[0];

describe('reportFirstAccountAtStartup', () => {
	let warn: ReturnType<typeof vi.spyOn>;
	let error: ReturnType<typeof vi.spyOn>;
	let info: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
		error = vi.spyOn(logger, 'error').mockImplementation(() => {});
		info = vi.spyOn(logger, 'info').mockImplementation(() => {});
	});

	afterEach(() => vi.restoreAllMocks());

	it('stays silent once an account exists', async () => {
		vi.mocked(getFirstAccountMode).mockResolvedValue(null);

		await reportFirstAccountAtStartup(db);

		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
		expect(info).not.toHaveBeenCalled();
	});

	it('warns with the script command when the instance is empty and the variable is missing', async () => {
		vi.mocked(getFirstAccountMode).mockResolvedValue('operator_only');

		await reportFirstAccountAtStartup(db);

		expect(warn).toHaveBeenCalledTimes(1);
		const line = String(warn.mock.calls[0]?.[0]);
		expect(line).toContain('INITIAL_ADMIN_EMAIL is not set');
		expect(line).toContain('node scripts/login-link.mjs');
	});

	it('does not write the named address into the log', async () => {
		vi.mocked(getFirstAccountMode).mockResolvedValue({
			mode: 'named_address',
			email: 'owner@example.com',
		});

		await reportFirstAccountAtStartup(db);

		expect(info).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(info.mock.calls)).not.toContain('owner@example.com');
	});

	it('reports a value that is not an address as an error, without echoing it', async () => {
		vi.mocked(getFirstAccountMode).mockResolvedValue({ mode: 'named_address', email: 'owner' });

		await reportFirstAccountAtStartup(db);

		expect(error).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(error.mock.calls)).not.toContain('"owner"');
	});
});
