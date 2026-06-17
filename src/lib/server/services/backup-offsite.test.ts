import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { useTestTransaction } from '../../../tests/helpers/db';
import { getAppSetting } from './app-settings';
import {
	buildRcloneEnv,
	setOffsiteConfig,
	getOffsiteStatus,
	clearOffsiteConfig,
	resolveOffsite,
	assertOffsiteDestinationSafe,
	scrubRcloneError,
} from './backup-offsite';
import { SsrfError } from '../utils/ssrf';

const execFileAsync = promisify(execFile);
async function hasRclone(): Promise<boolean> {
	try {
		await execFileAsync('rclone', ['version']);
		return true;
	} catch {
		return false;
	}
}
const rcloneAvailable = await hasRclone();

describe('backup-offsite — rclone env building', () => {
	it('B2 → type/account/key env + bucket remote (no obscure needed)', async () => {
		const { env, remote } = await buildRcloneEnv({
			provider: 'b2',
			account: 'kid',
			key: 'appkey',
			bucket: 'my-bucket',
		});
		expect(env.RCLONE_CONFIG_OFFSITE_TYPE).toBe('b2');
		expect(env.RCLONE_CONFIG_OFFSITE_ACCOUNT).toBe('kid');
		expect(env.RCLONE_CONFIG_OFFSITE_KEY).toBe('appkey');
		expect(remote).toBe('offsite:my-bucket');
	});

	it.skipIf(!rcloneAvailable)(
		'SFTP → obscures the password (never stored plaintext)',
		async () => {
			const { env, remote } = await buildRcloneEnv({
				provider: 'sftp',
				host: 'h.example.com',
				user: 'orimora',
				pass: 'plaintext-secret',
				path: 'backups',
			});
			expect(env.RCLONE_CONFIG_OFFSITE_TYPE).toBe('sftp');
			expect(env.RCLONE_CONFIG_OFFSITE_HOST).toBe('h.example.com');
			expect(env.RCLONE_CONFIG_OFFSITE_PASS).toBeTruthy();
			expect(env.RCLONE_CONFIG_OFFSITE_PASS).not.toBe('plaintext-secret'); // obscured
			expect(remote).toBe('offsite:backups');
		}
	);
});

describe('backup-offsite — destination SSRF guard (A3-M-27)', () => {
	// Literal IPs are validated synchronously (no DNS lookup), keeping the test
	// hermetic — no network. A public literal IP passes; a private one is rejected.
	it('rejects an SFTP host on a private/reserved address', async () => {
		await expect(
			assertOffsiteDestinationSafe({
				provider: 'sftp',
				host: '10.0.0.5',
				user: 'u',
				pass: 'p',
			})
		).rejects.toBeInstanceOf(SsrfError);
		await expect(
			assertOffsiteDestinationSafe({
				provider: 'sftp',
				host: '127.0.0.1',
				user: 'u',
				pass: 'p',
			})
		).rejects.toBeInstanceOf(SsrfError);
	});

	it('allows an SFTP host on a public address', async () => {
		await expect(
			assertOffsiteDestinationSafe({
				provider: 'sftp',
				host: '8.8.8.8',
				user: 'u',
				pass: 'p',
			})
		).resolves.toBeUndefined();
	});

	it('rejects a WebDAV URL pointing at a private IP or blocked host', async () => {
		await expect(
			assertOffsiteDestinationSafe({
				provider: 'webdav',
				url: 'https://10.0.0.5/dav',
				user: 'u',
				pass: 'p',
			})
		).rejects.toBeInstanceOf(SsrfError);
		await expect(
			assertOffsiteDestinationSafe({
				provider: 'webdav',
				url: 'https://localhost/dav',
				user: 'u',
				pass: 'p',
			})
		).rejects.toBeInstanceOf(SsrfError);
	});

	it('allows a WebDAV URL on a public address', async () => {
		await expect(
			assertOffsiteDestinationSafe({
				provider: 'webdav',
				url: 'https://8.8.8.8/dav',
				user: 'u',
				pass: 'p',
			})
		).resolves.toBeUndefined();
	});

	it('B2 has no user-controlled host — always passes', async () => {
		await expect(
			assertOffsiteDestinationSafe({ provider: 'b2', account: 'a', key: 'k', bucket: 'b' })
		).resolves.toBeUndefined();
	});

	it('setOffsiteConfig refuses to persist a private SFTP destination', async () => {
		// The guard runs before any DB access, so a never-touched db stub is safe
		// here — the call must reject before it would write to app_settings.
		const dbStub = {} as Parameters<typeof setOffsiteConfig>[0];
		await expect(
			setOffsiteConfig(dbStub, {
				provider: 'sftp',
				host: '192.168.1.10',
				user: 'u',
				pass: 'p',
			})
		).rejects.toBeInstanceOf(SsrfError);
	});
});

describe('backup-offsite — rclone error scrubbing (A3-M-29)', () => {
	it('strips URL userinfo so embedded credentials never reach the logger', () => {
		const out = scrubRcloneError({
			stderr: 'ERROR: failed to connect to https://alice:s3cr3t@dav.example.com/backups',
		});
		expect(out).toContain('https://***@dav.example.com');
		expect(out).not.toContain('s3cr3t');
		expect(out).not.toContain('alice:s3cr3t');
	});

	it('redacts RCLONE_CONFIG_OFFSITE_* secret env echoes', () => {
		const out = scrubRcloneError({
			stderr: 'ERROR: RCLONE_CONFIG_OFFSITE_PASS=obscured-xyz123 not accepted',
		});
		expect(out).not.toContain('obscured-xyz123');
		expect(out).toContain('***');
	});

	it('drops NOTICE/INFO/DEBUG noise, keeping the real ERROR line', () => {
		const out = scrubRcloneError({
			stderr: 'NOTICE: config file not found\nINFO: starting\nERROR: dial tcp: connection refused\nDEBUG: done',
		});
		expect(out).toContain('connection refused');
		expect(out).not.toContain('NOTICE');
		expect(out).not.toContain('DEBUG');
	});
});

describe('backup-offsite — persistence (encrypted at rest)', () => {
	const { getDb } = useTestTransaction();

	it('stores credentials encrypted; status + resolve reflect it; clear removes it', async () => {
		const db = getDb();
		expect((await getOffsiteStatus(db)).configured).toBe(false);

		await setOffsiteConfig(db, {
			provider: 'b2',
			account: 'kid',
			key: 'super-secret-app-key',
			bucket: 'bk',
		});

		// Raw stored value must NOT contain the plaintext secret.
		const raw = await getAppSetting<string>(db, 'backup_offsite_config');
		expect(raw).toBeTruthy();
		expect(raw).not.toContain('super-secret-app-key');

		const status = await getOffsiteStatus(db);
		expect(status).toMatchObject({ configured: true, provider: 'b2' });
		expect(status.target).toContain('bk');

		const resolved = await resolveOffsite(db);
		expect(resolved?.remote).toBe('offsite:bk');
		expect(resolved?.env?.RCLONE_CONFIG_OFFSITE_KEY).toBe('super-secret-app-key');

		await clearOffsiteConfig(db);
		expect((await getOffsiteStatus(db)).configured).toBe(false);
		expect(await resolveOffsite(db)).toBeNull();
	});
});
