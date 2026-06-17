#!/usr/bin/env node
/**
 * E5.2 — rotate an AES-256-GCM encryption key.
 *
 * Decrypts every ciphertext column protected by a given `*_ENCRYPTION_KEY` with
 * the OLD key and re-encrypts it with the NEW key, in a single transaction.
 *
 *   node scripts/rotate-encryption-key.mjs --key <identity|mfa|llm|publishing> \
 *        --old <64hex> --new <64hex> [--dry-run]
 *
 * Safety:
 *   - Per row: decrypt(OLD) → encrypt(NEW) → decrypt(NEW) and assert it equals the
 *     original plaintext BEFORE staging the write. Any row that fails to decrypt
 *     with OLD aborts the whole run — no partial/corrupt state.
 *   - --dry-run validates + counts every row but writes nothing.
 *   - Apply mode commits all columns atomically (one transaction).
 *
 * The crypto here is byte-compatible with `src/lib/server/crypto.ts` — keep them
 * in sync. After a successful run, swap the env var and restart the app.
 *
 * Off-site backup config (publishing key): `app_settings['backup_offsite_config']`
 * is encrypted with the same key but stored as a single jsonb value — the script
 * rotates it too (audit F7), so off-site DR is not silently broken by a rotation.
 */
import { resolve } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { loadEnv, repoRoot } from './lib/load-env.mjs';

loadEnv(resolve(repoRoot, '.env'));

// ── AES-256-GCM, identical to src/lib/server/crypto.ts ──────────────────────
const ALGORITHM = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

function resolveKey(secret) {
	const hex = secret.replace(/[^0-9a-f]/gi, '');
	if (hex.length === 64) return Buffer.from(hex, 'hex');
	return Buffer.from(secret.padEnd(32, '0').slice(0, 32), 'utf-8');
}

function encrypt(plaintext, keySecret) {
	const key = resolveKey(keySecret);
	const iv = randomBytes(IV_LEN);
	const cipher = createCipheriv(ALGORITHM, key, iv);
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
	const authTag = cipher.getAuthTag();
	return `${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

function decrypt(encrypted, keySecret) {
	const parts = String(encrypted).split(':');
	if (parts.length !== 3) throw new Error('Invalid encrypted value format');
	const key = resolveKey(keySecret);
	const iv = Buffer.from(parts[0], 'hex');
	const authTag = Buffer.from(parts[1], 'hex');
	const ciphertext = Buffer.from(parts[2], 'hex');
	if (iv.length !== IV_LEN) throw new Error('Invalid IV length');
	if (authTag.length !== TAG_LEN) throw new Error('Invalid auth tag length');
	const decipher = createDecipheriv(ALGORITHM, key, iv);
	decipher.setAuthTag(authTag);
	return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
}

// ── Migration surface (verified against the schema) ─────────────────────────
const TARGETS = {
	identity: [{ table: 'identity_providers', pk: 'id', col: 'config_encrypted' }],
	mfa: [{ table: 'mfa_totp', pk: 'user_id', col: 'secret_encrypted' }],
	llm: [{ table: 'team_llm_configs', pk: 'id', col: 'encrypted_api_key' }],
	publishing: [
		{ table: 'publishing_channels', pk: 'id', col: 'transport_config_encrypted' },
		{ table: 'webhooks', pk: 'id', col: 'secret_encrypted' },
	],
};

function arg(name) {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(msg) {
	console.error(`✖ ${msg}`);
	process.exit(1);
}

const keyName = arg('--key');
const oldKey = arg('--old');
const newKey = arg('--new');
const dryRun = process.argv.includes('--dry-run');

if (!keyName || !TARGETS[keyName]) fail(`--key must be one of: ${Object.keys(TARGETS).join(', ')}`);
if (!oldKey || !newKey) fail('both --old and --new are required');
if (oldKey === newKey) fail('--old and --new are identical');
for (const [flag, val] of [
	['--old', oldKey],
	['--new', newKey],
]) {
	if (!/^[0-9a-fA-F]{64}$/.test(val)) {
		console.warn(
			`⚠ ${flag} is not a 64-char hex key — it uses the low-entropy zero-pad fallback. Continue only for dev.`
		);
	}
}

const databaseUrl =
	process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';

async function main() {
	const sql = postgres(databaseUrl, { max: 1 });
	const targets = TARGETS[keyName];
	console.log(
		`\n${dryRun ? '[DRY RUN] ' : ''}Rotating ${keyName.toUpperCase()}_ENCRYPTION_KEY across ${targets.length} column(s)…\n`
	);

	try {
		// Phase 1: read + decrypt(OLD) + re-encrypt(NEW) + self-check. No writes.
		const planned = [];
		for (const t of targets) {
			const rows = await sql`
				SELECT ${sql(t.pk)} AS pk, ${sql(t.col)} AS val
				FROM ${sql(t.table)}
				WHERE ${sql(t.col)} IS NOT NULL`;
			let n = 0;
			for (const row of rows) {
				let plaintext;
				try {
					plaintext = decrypt(row.val, oldKey);
				} catch (e) {
					fail(
						`${t.table}.${t.col} pk=${row.pk}: cannot decrypt with --old (${e.message}). ` +
							`Wrong --old key, or already rotated. Aborting — nothing written.`
					);
				}
				const reEncrypted = encrypt(plaintext, newKey);
				if (decrypt(reEncrypted, newKey) !== plaintext) {
					fail(
						`${t.table}.${t.col} pk=${row.pk}: roundtrip self-check failed. Aborting.`
					);
				}
				planned.push({
					table: t.table,
					pk: t.pk,
					col: t.col,
					id: row.pk,
					val: reEncrypted,
				});
				n++;
			}
			console.log(`  ${t.table}.${t.col}: ${n} row(s)`);
		}

		// F7 (audit 2026-06-01): the off-site backup config is encrypted with the
		// PUBLISHING_ENCRYPTION_KEY but stored as a single jsonb string in
		// app_settings['backup_offsite_config'] (not a typed column). Rotate it here
		// too — otherwise it silently becomes undecryptable and off-site DR breaks.
		let offsite = null;
		if (keyName === 'publishing') {
			const [r] =
				await sql`SELECT value FROM app_settings WHERE key = 'backup_offsite_config'`;
			if (r && r.value != null) {
				const ciphertext = typeof r.value === 'string' ? r.value : String(r.value);
				let plaintext;
				try {
					plaintext = decrypt(ciphertext, oldKey);
				} catch (e) {
					fail(
						`app_settings[backup_offsite_config]: cannot decrypt with --old (${e.message}). Aborting — nothing written.`
					);
				}
				const reEncrypted = encrypt(plaintext, newKey);
				if (decrypt(reEncrypted, newKey) !== plaintext) {
					fail(
						'app_settings[backup_offsite_config]: roundtrip self-check failed. Aborting.'
					);
				}
				offsite = reEncrypted;
				console.log("  app_settings['backup_offsite_config']: 1 row");
			}
		}

		const total = planned.length + (offsite !== null ? 1 : 0);
		if (total === 0) {
			console.log('\nNothing to rotate (no rows). Done.');
		} else if (dryRun) {
			console.log(`\n[DRY RUN] ${total} row(s) would be re-encrypted. No changes written.`);
		} else {
			// Phase 2: write all columns + the off-site setting atomically.
			await sql.begin(async (tx) => {
				for (const p of planned) {
					await tx`UPDATE ${tx(p.table)} SET ${tx(p.col)} = ${p.val} WHERE ${tx(p.pk)} = ${p.id}`;
				}
				if (offsite !== null) {
					await tx`UPDATE app_settings SET value = ${tx.json(offsite)}, updated_at = now() WHERE key = 'backup_offsite_config'`;
				}
			});
			console.log(
				`\n✔ Re-encrypted ${total} row(s). Now set ${keyName.toUpperCase()}_ENCRYPTION_KEY to the new value and restart.`
			);
		}
	} finally {
		await sql.end();
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
