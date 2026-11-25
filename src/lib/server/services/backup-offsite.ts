/**
 * DR-15: in-app off-site destination configuration (no env/terminal needed).
 *
 * Credentials are AES-256-GCM-encrypted at rest (reusing the publishing
 * transport-credential key) and stored in `app_settings`. At egress/test time we
 * build per-invocation `RCLONE_CONFIG_OFFSITE_*` env vars and use the remote
 * `offsite:<path>` — env vars (vs a connection string) avoid escaping pitfalls
 * with arbitrary credential characters. SFTP/WebDAV passwords are obscured via
 * `rclone obscure` (rclone config stores passwords obscured, not plaintext).
 *
 * Precedence: a UI-configured destination wins; otherwise the advanced
 * `BACKUP_RCLONE_REMOTE` env (with ambient rclone config) is used.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { encrypt, decrypt } from '../crypto';
import { config } from '../config';
import { logger } from '../logger';
import { assertSafeOutboundUrl, SsrfError } from '../utils/ssrf';
import { getAppSetting, setAppSetting } from './app-settings';
import type { DbOrTx } from '#lib/server/db/index.ts';

const execFileAsync = promisify(execFile);
const OFFSITE_SETTING = 'backup_offsite_config';
const REMOTE_NAME = 'offsite';

export type OffsiteProvider = 'b2' | 'sftp' | 'webdav';

export interface OffsiteConfigInput {
	provider: OffsiteProvider;
	// Backblaze B2
	account?: string;
	key?: string;
	bucket?: string;
	// SFTP / WebDAV shared
	host?: string;
	port?: number;
	user?: string;
	pass?: string;
	path?: string;
	// WebDAV
	url?: string;
	vendor?: string;
}

/** Validation for the in-app off-site form (shared by set + test endpoints). */
export const offsiteConfigSchema = z.discriminatedUnion('provider', [
	z.object({
		provider: z.literal('b2'),
		account: z.string().min(1),
		key: z.string().min(1),
		bucket: z.string().min(1),
	}),
	z.object({
		provider: z.literal('sftp'),
		host: z.string().min(1),
		port: z.coerce.number().int().min(1).max(65535).optional(),
		user: z.string().min(1),
		pass: z.string().min(1),
		path: z.string().optional(),
	}),
	z.object({
		provider: z.literal('webdav'),
		url: z.string().url(),
		vendor: z.string().optional(),
		user: z.string().min(1),
		pass: z.string().min(1),
		path: z.string().optional(),
	}),
]);

interface StoredOffsite {
	config: OffsiteConfigInput;
	configuredAt: string;
}

export interface OffsiteStatus {
	configured: boolean;
	provider: OffsiteProvider | null;
	/** Non-secret human-readable destination, e.g. "b2: my-bucket/orimora". */
	target: string | null;
	configuredAt: string | null;
}

/**
 * A3-M-27/M-29: rclone talks to the destination directly — it does NOT go
 * through `safeOutboundFetch`, so an SFTP/WebDAV host pointed at an internal
 * address turns an off-site backup into an SSRF egress of the full DB dump +
 * uploads. Validate the destination host (reject private/reserved IPs, with a
 * best-effort DNS-rebinding check) at save, test AND delivery. Backblaze B2
 * always talks to its fixed cloud endpoint, so there is no user-controlled host
 * to validate there. Throws `SsrfError` on a disallowed destination.
 */
export async function assertOffsiteDestinationSafe(c: OffsiteConfigInput): Promise<void> {
	if (c.provider === 'webdav') {
		if (c.url) await assertSafeOutboundUrl(c.url);
		return;
	}
	if (c.provider === 'sftp') {
		if (!c.host) return;
		// SFTP is not HTTP — borrow the host/IP/DNS checks via a synthetic URL so
		// the same private-IP list and DNS policy as every other outbound path apply.
		await assertSafeOutboundUrl(`sftp://${c.host}:${c.port ?? 22}`, { requireHttps: false });
	}
	// b2: fixed Backblaze endpoint — nothing user-controlled to resolve.
}

/**
 * A3-M-29: produce a log-safe one-liner from an rclone failure. rclone echoes
 * the remote (which for the env-override path may be a connection string with
 * credentials) and sometimes URL userinfo in its stderr. Strip the NOTICE/INFO/
 * DEBUG noise, then redact anything credential-like before it reaches the
 * logger (which does NOT scrub — see root CLAUDE.md datenschutz).
 */
export function scrubRcloneError(err: unknown): string {
	const e = err as { stderr?: string; message?: string };
	const raw = `${e.message ?? ''}\n${e.stderr ?? ''}`;
	let s = cleanRcloneError(raw) || (err instanceof Error ? err.message : String(err));
	// scheme://user:pass@host → scheme://***@host
	s = s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/gi, '$1***@');
	// RCLONE_CONFIG_OFFSITE_PASS=… / _KEY=… / _SECRET=… echoes
	s = s.replace(/(RCLONE_CONFIG_\w*?(?:PASS|KEY|SECRET|TOKEN)\w*\s*[=:]\s*)\S+/gi, '$1***');
	// inline pass=…/secret:…/token=… patterns
	s = s.replace(/\b(pass(?:word)?|secret|token|key)(["']?\s*[=:]\s*["']?)\S+/gi, '$1$2***');
	return s.slice(0, 2000);
}

async function obscure(secret: string): Promise<string> {
	const { stdout } = await execFileAsync('rclone', ['obscure', secret], {
		timeout: 10_000,
		env: { ...process.env, RCLONE_CONFIG: '/dev/null' },
	});
	return stdout.trim();
}

/** Build the rclone env + remote string for a config (secrets included — transient). */
export async function buildRcloneEnv(
	c: OffsiteConfigInput
): Promise<{ env: Record<string, string>; remote: string }> {
	const e = (k: string, v: string | undefined) =>
		v ? { [`RCLONE_CONFIG_OFFSITE_${k}`]: v } : {};
	// We supply the whole remote via RCLONE_CONFIG_OFFSITE_* env, so point rclone
	// at an empty config file: avoids the noisy "config file not found" NOTICE
	// that otherwise masks the real error in the connection test.
	const base = { RCLONE_CONFIG: '/dev/null' };
	if (c.provider === 'b2') {
		const path = c.bucket ?? '';
		return {
			env: {
				...base,
				RCLONE_CONFIG_OFFSITE_TYPE: 'b2',
				...e('ACCOUNT', c.account),
				...e('KEY', c.key),
			},
			remote: `${REMOTE_NAME}:${path}`,
		};
	}
	if (c.provider === 'sftp') {
		return {
			env: {
				...base,
				RCLONE_CONFIG_OFFSITE_TYPE: 'sftp',
				...e('HOST', c.host),
				...e('USER', c.user),
				...e('PORT', c.port ? String(c.port) : undefined),
				...(c.pass ? { RCLONE_CONFIG_OFFSITE_PASS: await obscure(c.pass) } : {}),
			},
			remote: `${REMOTE_NAME}:${c.path ?? ''}`,
		};
	}
	// webdav
	return {
		env: {
			...base,
			RCLONE_CONFIG_OFFSITE_TYPE: 'webdav',
			...e('URL', c.url),
			...e('VENDOR', c.vendor ?? 'other'),
			...e('USER', c.user),
			...(c.pass ? { RCLONE_CONFIG_OFFSITE_PASS: await obscure(c.pass) } : {}),
		},
		remote: `${REMOTE_NAME}:${c.path ?? ''}`,
	};
}

function targetSummary(c: OffsiteConfigInput): string {
	if (c.provider === 'b2') return `b2: ${c.bucket ?? ''}`;
	if (c.provider === 'sftp') return `sftp: ${c.user ?? ''}@${c.host ?? ''}:${c.path ?? ''}`;
	return `webdav: ${c.url ?? ''}`;
}

export async function getOffsiteStatus(db: DbOrTx): Promise<OffsiteStatus> {
	const stored = await readStored(db);
	if (!stored) {
		// Fall back to the advanced env override for status display.
		if (config.backup.rcloneRemote) {
			return {
				configured: true,
				provider: null,
				target: `env: ${config.backup.rcloneRemote}`,
				configuredAt: null,
			};
		}
		return { configured: false, provider: null, target: null, configuredAt: null };
	}
	return {
		configured: true,
		provider: stored.config.provider,
		target: targetSummary(stored.config),
		configuredAt: stored.configuredAt,
	};
}

async function readStored(db: DbOrTx): Promise<StoredOffsite | null> {
	const enc = await getAppSetting<string>(db, OFFSITE_SETTING);
	if (!enc) return null;
	try {
		return JSON.parse(decrypt(enc, config.publishingEncryptionKey)) as StoredOffsite;
	} catch (err) {
		logger.error('Failed to decrypt off-site config', { error: err });
		return null;
	}
}

export async function setOffsiteConfig(db: DbOrTx, input: OffsiteConfigInput): Promise<void> {
	// A3-M-27: reject an SSRF-unsafe destination at write time so it never lands
	// in app_settings. Throws SsrfError → the route maps it to a 4xx.
	await assertOffsiteDestinationSafe(input);
	const stored: StoredOffsite = { config: input, configuredAt: new Date().toISOString() };
	await setAppSetting(
		db,
		OFFSITE_SETTING,
		encrypt(JSON.stringify(stored), config.publishingEncryptionKey)
	);
}

export async function clearOffsiteConfig(db: DbOrTx): Promise<void> {
	await setAppSetting(db, OFFSITE_SETTING, null);
}

/**
 * Resolve the off-site target for an egress run. UI config wins; otherwise the
 * advanced `BACKUP_RCLONE_REMOTE` env (with ambient rclone config). `null` = none.
 */
export async function resolveOffsite(
	db: DbOrTx
): Promise<{ remote: string; env?: Record<string, string> } | null> {
	const stored = await readStored(db);
	if (stored) {
		// A3-M-27: re-validate at delivery time (config may predate the check, or
		// the host may now rebind to a private address). On a disallowed target we
		// fail closed — return null so nothing egresses, rather than shipping the
		// backup to an attacker-reachable host.
		try {
			await assertOffsiteDestinationSafe(stored.config);
		} catch (err) {
			if (err instanceof SsrfError) {
				logger.error(
					'Off-site destination blocked at delivery (SSRF guard) — skipping egress',
					{
						provider: stored.config.provider,
						reason: err.code,
					}
				);
				return null;
			}
			throw err;
		}
		return buildRcloneEnv(stored.config);
	}
	if (config.backup.rcloneRemote) return { remote: config.backup.rcloneRemote };
	return null;
}

/** Strip rclone NOTICE/INFO/DEBUG noise so only real ERROR lines remain. */
function cleanRcloneError(raw: string): string {
	const lines = raw
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l && !/\b(NOTICE|INFO|DEBUG)\b/.test(l));
	return lines.join('\n').trim();
}

/** Validate connectivity by listing the remote. Returns a friendly result. */
export async function testOffsiteConfig(
	input: OffsiteConfigInput
): Promise<{ ok: boolean; message: string }> {
	try {
		// A3-M-27: validate the destination host before we let rclone connect.
		await assertOffsiteDestinationSafe(input);
		const { env, remote } = await buildRcloneEnv(input);
		await execFileAsync(
			'rclone',
			['lsd', remote, '--max-depth', '1', '--log-level', 'ERROR', '--contimeout', '15s'],
			{ timeout: 30_000, env: { ...process.env, ...env } }
		);
		return { ok: true, message: 'Connection OK' };
	} catch (err) {
		if (err instanceof SsrfError) {
			return {
				ok: false,
				message: 'Destination host is not allowed (blocked or private network).',
			};
		}
		const e = err as { stderr?: string; killed?: boolean; signal?: string };
		if (e.killed || e.signal === 'SIGTERM') {
			return { ok: false, message: 'Timed out — check host, port and firewall.' };
		}
		const msg = scrubRcloneError(err) || 'Connection failed';
		return { ok: false, message: msg };
	}
}
