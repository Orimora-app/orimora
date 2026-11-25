/**
 * Backup encryption (DR-8) — age, asymmetric.
 *
 * The instance holds ONLY the recipient public key (stored in `app_settings`);
 * everything that LEAVES the host (off-site copy + download) is encrypted to it.
 * The matching private key is shown to the operator exactly once as a recovery
 * code and is NEVER persisted server-side — so a full host compromise cannot
 * read or forge a readable backup. Losing the recovery code means the off-site
 * backups are unrecoverable; that is inherent and is communicated loudly in the
 * setup UI + runbook.
 *
 * Uses the bundled `age`/`age-keygen` binaries (Dockerfile). Local on-host
 * copies stay plaintext — the host already holds the live plaintext DB, so the
 * common "restore yesterday locally" path needs no key.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { getAppSetting, setAppSetting } from './app-settings';
import type { DbOrTx } from '#lib/server/db/index.ts';

const execFileAsync = promisify(execFile);

const PUBLIC_KEY_SETTING = 'backup_encryption_public_key';

interface StoredKey {
	publicKey: string;
	fingerprint: string;
	configuredAt: string;
}

export interface BackupEncryptionStatus {
	configured: boolean;
	/** Short, non-secret fingerprint of the public key for the operator to recognise. */
	fingerprint: string | null;
	configuredAt: string | null;
}

/** Short, stable, non-secret fingerprint of a public key. */
export function fingerprintPublicKey(publicKey: string): string {
	return createHash('sha256').update(publicKey.trim()).digest('hex').slice(0, 16);
}

/** Generate an age X25519 keypair via the bundled `age-keygen`. */
export async function generateAgeKeypair(): Promise<{ publicKey: string; privateKey: string }> {
	const { stdout } = await execFileAsync('age-keygen', [], { timeout: 10_000 });
	const lines = stdout.split('\n');
	const privateKey = lines.find((l) => l.startsWith('AGE-SECRET-KEY-'))?.trim();
	const publicKey = lines
		.find((l) => l.includes('public key:'))
		?.split('public key:')[1]
		?.trim();
	if (!privateKey || !publicKey) {
		throw new Error('age-keygen produced unexpected output');
	}
	return { publicKey, privateKey };
}

export async function getBackupPublicKey(db: DbOrTx): Promise<string | null> {
	const stored = await getAppSetting<StoredKey>(db, PUBLIC_KEY_SETTING);
	return stored?.publicKey ?? null;
}

export async function getBackupEncryptionStatus(db: DbOrTx): Promise<BackupEncryptionStatus> {
	const stored = await getAppSetting<StoredKey>(db, PUBLIC_KEY_SETTING);
	return {
		configured: Boolean(stored?.publicKey),
		fingerprint: stored?.fingerprint ?? null,
		configuredAt: stored?.configuredAt ?? null,
	};
}

/** Persist the recipient public key (and its fingerprint). The private key is NOT stored. */
export async function setBackupPublicKey(db: DbOrTx, publicKey: string): Promise<StoredKey> {
	const rec: StoredKey = {
		publicKey: publicKey.trim(),
		fingerprint: fingerprintPublicKey(publicKey),
		configuredAt: new Date().toISOString(),
	};
	await setAppSetting(db, PUBLIC_KEY_SETTING, rec);
	return rec;
}

/**
 * Encrypt a file to a `.age` artifact for the given recipient public key.
 * Returns the destination path (`<src>.age` by default). Used for every
 * artifact that leaves the host (off-site + download).
 */
export async function encryptFileToAge(
	srcPath: string,
	publicKey: string,
	destPath?: string
): Promise<string> {
	const dest = destPath ?? `${srcPath}.age`;
	await execFileAsync('age', ['-r', publicKey.trim(), '-o', dest, srcPath], {
		timeout: 600_000,
	});
	return dest;
}
