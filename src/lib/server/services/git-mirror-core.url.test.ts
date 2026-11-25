/**
 * A3-M-24 — git-mirror repo URL validation.
 *
 * simple-git shells out to `git`, which connects to the repo host DIRECTLY —
 * it never passes through `safeOutboundFetch`. The host allow-list alone does
 * not stop a public-looking allow-listed host (or a DNS-rebinding attack) from
 * resolving to an internal address, so `validateGitRepoUrl` additionally
 * DNS-resolves the host and rejects private/reserved IPs via
 * `assertSafeOutboundUrl`. These tests mock the SSRF helper to stay hermetic
 * (no real DNS) and assert the allow-list + SSRF integration.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { assertSafeOutboundUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import { validateGitRepoUrl, GitMirrorError } from './git-mirror-core';

vi.mock('#lib/server/utils/ssrf.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/utils/ssrf.ts')>(
		'#lib/server/utils/ssrf.ts'
	);
	return {
		...actual,
		assertSafeOutboundUrl: vi.fn().mockResolvedValue(new URL('https://github.com/o/r')),
	};
});

describe('validateGitRepoUrl — allow-list + SSRF (A3-M-24)', () => {
	beforeEach(() => {
		vi.mocked(assertSafeOutboundUrl).mockReset();
		vi.mocked(assertSafeOutboundUrl).mockResolvedValue(new URL('https://github.com/o/r'));
	});

	it('rejects SSH URLs', async () => {
		await expect(validateGitRepoUrl('git@github.com:o/r.git')).rejects.toBeInstanceOf(
			GitMirrorError
		);
		await expect(validateGitRepoUrl('ssh://git@github.com/o/r')).rejects.toBeInstanceOf(
			GitMirrorError
		);
	});

	it('rejects non-HTTPS URLs', async () => {
		await expect(validateGitRepoUrl('http://github.com/o/r')).rejects.toBeInstanceOf(
			GitMirrorError
		);
	});

	it('rejects a host that is not in the allow-list — before any DNS resolve', async () => {
		await expect(validateGitRepoUrl('https://evil.example.com/o/r')).rejects.toBeInstanceOf(
			GitMirrorError
		);
		// The allow-list gate short-circuits — no outbound validation attempted.
		expect(assertSafeOutboundUrl).not.toHaveBeenCalled();
	});

	it('accepts a known public host and DNS-validates it with allowPrivateIp=false', async () => {
		await expect(validateGitRepoUrl('https://github.com/o/r')).resolves.toBeUndefined();
		expect(assertSafeOutboundUrl).toHaveBeenCalledWith(
			'https://github.com/o/r',
			expect.objectContaining({ allowPrivateIp: false })
		);
	});

	it('maps an SSRF rejection on an allow-listed host to a DISALLOWED_HOST GitMirrorError', async () => {
		vi.mocked(assertSafeOutboundUrl).mockRejectedValueOnce(
			new SsrfError('PRIVATE_IP', 'resolves to 10.0.0.5')
		);
		await expect(validateGitRepoUrl('https://github.com/o/r')).rejects.toMatchObject({
			code: 'DISALLOWED_HOST',
		});
	});

	it('accepts a subdomain of a known host (e.g. raw.githubusercontent matched via suffix)', async () => {
		await expect(validateGitRepoUrl('https://api.github.com/o/r')).resolves.toBeUndefined();
		expect(assertSafeOutboundUrl).toHaveBeenCalled();
	});
});
