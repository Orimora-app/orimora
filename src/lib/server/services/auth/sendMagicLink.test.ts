import { beforeAll, describe, it, expect } from 'vitest';
import { sendMagicLink } from './sendMagicLink';
import { InfrastructureError } from '#lib/server/errors.ts';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';

describe('sendMagicLink use-case (M-3, H-1)', () => {
	const { getDb } = useTestTransaction();

	// An instance in use. While no account exists the first-account rule decides
	// who gets a link (covered in auth/account-creation.test.ts).
	beforeAll(async () => {
		await seedTestTeam('send-magic-link-' + Date.now(), getDb());
	});

	it('creates a token and enqueues the rendered email (happy path)', async () => {
		const db = getDb();
		const sent: Array<[string, string, string, string | undefined]> = [];
		const queueEmail = async (
			to: string,
			subject: string,
			html: string,
			text?: string
		): Promise<void> => {
			sent.push([to, subject, html, text]);
		};

		await sendMagicLink({ db, queueEmail }, { email: 'user@example.com', locale: 'en' });

		expect(sent).toHaveLength(1);
		const [to, subject, html] = sent[0]!;
		expect(to).toBe('user@example.com');
		expect(subject).toBeTruthy();
		expect(html).toContain('/verify?token=');
	});

	it('wraps a token-creation (DB) failure as InfrastructureError(db)', async () => {
		const throwingDb = {
			insert: () => ({ values: () => Promise.reject(new Error('db down')) }),
		} as never;

		const err = await sendMagicLink(
			{ db: throwingDb, queueEmail: async () => {} },
			{ email: 'a@b.co', locale: 'en' }
		).catch((e: unknown) => e);

		expect(err).toBeInstanceOf(InfrastructureError);
		expect((err as InfrastructureError).subsystem).toBe('db');
		expect((err as InfrastructureError).kind).toBe('infrastructure');
	});

	it('wraps an enqueue (Redis) failure as InfrastructureError(redis)', async () => {
		const db = getDb();
		const failingQueue = async (): Promise<void> => {
			throw new Error('redis down');
		};

		const err = await sendMagicLink(
			{ db, queueEmail: failingQueue },
			{ email: 'a@b.co', locale: 'en' }
		).catch((e: unknown) => e);

		expect(err).toBeInstanceOf(InfrastructureError);
		expect((err as InfrastructureError).subsystem).toBe('redis');
	});
});
