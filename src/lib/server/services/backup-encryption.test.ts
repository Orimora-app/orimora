import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestTransaction } from '../../../tests/helpers/db';
import { getAppSetting, setAppSetting } from './app-settings';
import {
	generateAgeKeypair,
	encryptFileToAge,
	fingerprintPublicKey,
	setBackupPublicKey,
	getBackupPublicKey,
	getBackupEncryptionStatus,
} from './backup-encryption';

const execFileAsync = promisify(execFile);

async function hasTool(bin: string): Promise<boolean> {
	try {
		await execFileAsync(bin, ['--version']);
		return true;
	} catch {
		return false;
	}
}

const ageAvailable = (await hasTool('age')) && (await hasTool('age-keygen'));

describe.skipIf(!ageAvailable)('backup-encryption — age crypto (DR-8)', () => {
	it('generates a keypair and round-trips a file (only the private key decrypts)', async () => {
		const { publicKey, privateKey } = await generateAgeKeypair();
		expect(publicKey.startsWith('age1')).toBe(true);
		expect(privateKey.startsWith('AGE-SECRET-KEY-')).toBe(true);

		const dir = await mkdtemp(join(tmpdir(), 'orimora-age-'));
		try {
			const src = join(dir, 'secret.txt');
			const payload = 'top-secret-backup-bytes-✓';
			await writeFile(src, payload);

			// Encrypt to the public key (what the host does on egress).
			const enc = await encryptFileToAge(src, publicKey);
			expect(enc).toBe(`${src}.age`);
			const encBytes = await readFile(enc);
			expect(encBytes.toString('utf-8')).not.toContain(payload); // actually encrypted

			// Only the private key (off-host recovery code) can decrypt.
			const idFile = join(dir, 'key.txt');
			await writeFile(idFile, privateKey);
			const { stdout } = await execFileAsync('age', ['-d', '-i', idFile, enc]);
			expect(stdout).toBe(payload);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('fingerprint is stable and non-secret', () => {
		const fp1 = fingerprintPublicKey('age1examplekey');
		const fp2 = fingerprintPublicKey('  age1examplekey  ');
		expect(fp1).toBe(fp2); // trims
		expect(fp1).toHaveLength(16);
	});
});

describe('backup-encryption — public-key persistence (app_settings)', () => {
	const { getDb } = useTestTransaction();

	it('app_settings round-trips a JSON value and upserts', async () => {
		const db = getDb();
		expect(await getAppSetting(db, 'dr8-test-key')).toBeNull();
		await setAppSetting(db, 'dr8-test-key', { a: 1 });
		expect(await getAppSetting(db, 'dr8-test-key')).toEqual({ a: 1 });
		await setAppSetting(db, 'dr8-test-key', { a: 2, b: 'x' });
		expect(await getAppSetting(db, 'dr8-test-key')).toEqual({ a: 2, b: 'x' });
	});

	it('stores only the public key + fingerprint; status reflects configuration', async () => {
		const db = getDb();
		expect((await getBackupEncryptionStatus(db)).configured).toBe(false);

		const pub = 'age1qy8e7xufhg9 q'.replace(/\s/g, ''); // shape-only, not a real key
		const rec = await setBackupPublicKey(db, pub);
		expect(rec.fingerprint).toHaveLength(16);

		expect(await getBackupPublicKey(db)).toBe(pub);
		const status = await getBackupEncryptionStatus(db);
		expect(status.configured).toBe(true);
		expect(status.fingerprint).toBe(rec.fingerprint);
		expect(status.configuredAt).toBeTruthy();
	});
});
