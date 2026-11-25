/**
 * F-05-009 — webhook signing secret is encrypted at rest.
 *
 * Pre-fix: webhooks.secret stored plain text → DB-read breach = total
 * loss of HMAC integrity (attacker can forge X-Orimora-Signature for any
 * subscriber URL).
 *
 * Post-fix: createWebhook writes only the ciphertext to secret_encrypted
 * and explicitly NULLs the plain `secret` column. Legacy rows that still
 * have a plain secret are lazily re-encrypted on first read.
 *
 * A3-M-25: the signing secret is no longer enqueued onto the Redis job —
 * the worker resolves it from the DB at delivery time via
 * `loadWebhookSecretById`, which is also where the decrypt + lazy-upgrade now
 * happens. These tests therefore assert resolution at that helper, not at
 * dispatch time.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createWebhook, loadWebhookSecretById } from './webhooks';
import { webhooks } from '#lib/server/db/schema/index.ts';
import { encrypt, decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

vi.mock('#lib/server/queues/index.ts', () => ({
	queueWebhookDelivery: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('#lib/server/utils/ssrf.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/utils/ssrf.ts')>(
		'#lib/server/utils/ssrf.ts'
	);
	return {
		...actual,
		validateWebhookUrl: vi.fn().mockResolvedValue(undefined),
	};
});

describe('F-05-009 — webhook secret encryption at rest', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('wh-crypto-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('createWebhook persists secret_encrypted only — plain column is NULL', async () => {
		const db = getDb();
		const wh = await createWebhook(db, teamId, userId, {
			name: 'crypto-test',
			url: 'https://example.com/wh',
			events: ['document.created'],
		});

		expect(wh.secret).toBeTruthy();
		expect(wh.secret.length).toBeGreaterThanOrEqual(16);

		const [row] = await db.select().from(webhooks).where(eq(webhooks.id, wh.id));
		expect(row).toBeDefined();
		expect(row?.secret).toBeNull();
		expect(row?.secretEncrypted).toBeTruthy();

		// Ciphertext is the documented `iv:tag:ct` triple of hex chunks.
		const parts = row?.secretEncrypted?.split(':') ?? [];
		expect(parts.length).toBe(3);
		expect(parts.every((p) => /^[0-9a-f]+$/.test(p))).toBe(true);

		// Round-trip with the production key resolves to the plaintext we returned.
		const roundTripped = decrypt(row!.secretEncrypted!, config.publishingEncryptionKey);
		expect(roundTripped).toBe(wh.secret);
	});

	it('loadWebhookSecretById decrypts secret_encrypted to the plain HMAC secret', async () => {
		const db = getDb();

		const wh = await createWebhook(db, teamId, userId, {
			name: 'crypto-dispatch',
			url: 'https://example.com/wh-dispatch',
			events: ['document.created'],
		});

		// A3-M-25: the worker resolves the secret by id at delivery time — this is
		// the path that feeds the HMAC, replacing the old enqueue-time secret.
		const resolved = await loadWebhookSecretById(db, wh.id);
		expect(resolved).toBe(wh.secret);
	});

	it('loadWebhookSecretById returns null for an unknown webhook id', async () => {
		const db = getDb();
		const resolved = await loadWebhookSecretById(db, '00000000-0000-0000-0000-000000000000');
		expect(resolved).toBeNull();
	});

	it('lazy-re-encrypts a legacy row with only the plain `secret` column on first resolve', async () => {
		const db = getDb();

		// Simulate a pre-migration row: plain secret, no ciphertext.
		const legacySecret = 'test-legacy-plain-secret-1234567890ab';
		const legacy = takeFirst(
			await db
				.insert(webhooks)
				.values({
					teamId,
					createdById: userId,
					name: 'legacy-row',
					url: 'https://example.com/wh-legacy',
					secret: legacySecret,
					secretEncrypted: null,
					events: ['document.created'],
				})
				.returning(),
			'legacy-wh'
		);

		// Resolving via the worker path returns the plain secret…
		const resolved = await loadWebhookSecretById(db, legacy.id);
		expect(resolved).toBe(legacySecret);

		// …and lazily upgrades the row to ciphertext-only at rest.
		const [after] = await db.select().from(webhooks).where(eq(webhooks.id, legacy.id));
		expect(after?.secretEncrypted).toBeTruthy();
		expect(after?.secret).toBeNull();
		expect(decrypt(after!.secretEncrypted!, config.publishingEncryptionKey)).toBe(legacySecret);
	});

	it('round-trip via crypto helpers matches what the service persists', async () => {
		const sample = 'sample-secret-for-roundtrip-1234';
		const ct = encrypt(sample, config.publishingEncryptionKey);
		expect(decrypt(ct, config.publishingEncryptionKey)).toBe(sample);
	});
});
