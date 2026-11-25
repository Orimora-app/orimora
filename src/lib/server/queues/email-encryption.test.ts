/**
 * A3-H-16 — outbound email job payloads are encrypted at rest in Redis.
 *
 * The rendered email body carries magic-link / email-change / account-deletion
 * tokens inside its links. Before the fix those landed in the BullMQ `email`
 * queue as cleartext `{ to, subject, html, text }` and lingered there for the
 * `removeOnComplete` window — a Redis-read breach leaked live auth tokens.
 *
 * Post-fix `queueEmail` enqueues only an `enc` envelope (AES-256-GCM with the
 * dedicated `emailQueueSecret`); the worker decrypts on dequeue. These tests
 * lock down that the enqueued job carries no cleartext PII/token.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { queueEmail, emailQueue } from './index';
import { decrypt } from '../crypto';
import { config } from '#lib/server/config.ts';

describe('A3-H-16 — email job payload encryption', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('enqueues only an encrypted envelope — no cleartext to/subject/html/text', async () => {
		const add = vi.spyOn(emailQueue, 'add').mockResolvedValue({} as never);

		const to = 'recipient@example.com';
		const subject = 'Reset your password';
		const html = '<a href="https://app/verify?token=super-secret-token-123">Verify</a>';
		const text = 'Verify: https://app/verify?token=super-secret-token-123';

		await queueEmail(to, subject, html, text);

		expect(add).toHaveBeenCalledTimes(1);
		const [jobName, data] = add.mock.calls[0]!;
		expect(jobName).toBe('send');

		const payload = data as Record<string, unknown>;
		// Only the ciphertext envelope is present — no plaintext fields leak.
		expect(payload.enc).toBeTruthy();
		expect(payload.to).toBeUndefined();
		expect(payload.subject).toBeUndefined();
		expect(payload.html).toBeUndefined();
		expect(payload.text).toBeUndefined();

		// The ciphertext string must not contain the token or recipient verbatim.
		const enc = payload.enc as string;
		expect(enc).not.toContain('super-secret-token-123');
		expect(enc).not.toContain(to);
	});

	it('envelope decrypts with emailQueueSecret back to the original message', async () => {
		const add = vi.spyOn(emailQueue, 'add').mockResolvedValue({} as never);

		const to = 'roundtrip@example.com';
		const subject = 'Hello';
		const html = '<p>body</p>';
		const text = 'body';

		await queueEmail(to, subject, html, text);

		const [, data] = add.mock.calls[0]!;
		const enc = (data as { enc: string }).enc;
		const decoded = JSON.parse(decrypt(enc, config.emailQueueSecret));
		expect(decoded).toEqual({ to, subject, html, text });
	});

	it('omitted text round-trips as undefined', async () => {
		const add = vi.spyOn(emailQueue, 'add').mockResolvedValue({} as never);

		await queueEmail('x@example.com', 'Subj', '<p>hi</p>');

		const [, data] = add.mock.calls[0]!;
		const decoded = JSON.parse(decrypt((data as { enc: string }).enc, config.emailQueueSecret));
		expect(decoded.to).toBe('x@example.com');
		expect(decoded.text).toBeUndefined();
	});
});
