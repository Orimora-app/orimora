import { describe, it, expect, vi, beforeEach } from 'vitest';
import { validateEncryptionKeys } from './config-encryption-check';
import { logger } from '#lib/server/logger.ts';

vi.mock('#lib/server/logger.ts', () => ({
	logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const STRONG = 'a1b2c3d4'.repeat(8); // 64 hex chars
const WEAK = 'short-secret';

beforeEach(() => {
	vi.clearAllMocks();
});

describe('validateEncryptionKeys', () => {
	it('passes silently when every key is proper 64-char hex', () => {
		expect(() =>
			validateEncryptionKeys(
				[
					['LLM_ENCRYPTION_KEY', STRONG],
					['MFA_ENCRYPTION_KEY', STRONG],
				],
				{ strict: true }
			)
		).not.toThrow();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('warns but keeps running when a key is weak and strict is off', () => {
		validateEncryptionKeys([['LLM_ENCRYPTION_KEY', WEAK]], { strict: false });
		expect(logger.warn).toHaveBeenCalledWith('weak_encryption_key', {
			key: 'LLM_ENCRYPTION_KEY',
		});
	});

	it('never logs the key material itself, only its name', () => {
		validateEncryptionKeys([['LLM_ENCRYPTION_KEY', WEAK]], { strict: false });
		const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
		expect(logged).not.toContain(WEAK);
	});

	it('refuses to start when a key is weak and strict is on', () => {
		expect(() =>
			validateEncryptionKeys([['PUBLISHING_ENCRYPTION_KEY', WEAK]], { strict: true })
		).toThrow(/PUBLISHING_ENCRYPTION_KEY.*ENCRYPTION_KEY_STRICT=true/s);
	});

	it('reports every weak key, not just the first', () => {
		validateEncryptionKeys(
			[
				['A_KEY', WEAK],
				['B_KEY', STRONG],
				['C_KEY', WEAK],
			],
			{ strict: false }
		);
		expect(logger.warn).toHaveBeenCalledTimes(2);
		const names = vi.mocked(logger.warn).mock.calls.map((c) => (c[1] as { key: string }).key);
		expect(names).toEqual(['A_KEY', 'C_KEY']);
	});

	it('treats an empty key as weak rather than skipping it', () => {
		validateEncryptionKeys([['EMPTY_KEY', '']], { strict: false });
		expect(logger.warn).toHaveBeenCalledWith('weak_encryption_key', { key: 'EMPTY_KEY' });
	});
});
