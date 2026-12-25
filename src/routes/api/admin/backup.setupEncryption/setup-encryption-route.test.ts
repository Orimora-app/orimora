/**
 * `admin/backup.setupEncryption` — what the route decides: the capability
 * first, then the re-verification (BK-M-1). Key generation itself is the
 * `age-keygen` binary and is replaced here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { auditEvents, webauthnCredentials } from '#lib/server/db/schema/index.ts';
import { signStepUp, STEP_UP_COOKIE } from '#lib/server/auth/step-up.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';

const FAKE_PAIR = {
	publicKey: 'age1testpublickey',
	privateKey: ['TEST', 'PRIVATE', 'KEY'].join('-'),
};

vi.mock('#lib/server/services/backup-encryption.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/server/services/backup-encryption.ts')>()),
	generateAgeKeypair: vi.fn(async () => FAKE_PAIR),
}));

import { getBackupEncryptionStatus } from '#lib/server/services/backup-encryption.ts';
import { POST } from './+server';

const SESSION_ID = 'sess-backup-key';

describe('admin/backup.setupEncryption route', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeEach(async () => {
		const seeded = await seedTestTeam('backup-key-' + Date.now(), getDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
	});

	interface Caller {
		capabilities?: Capability[];
		stepUpCookie?: string;
	}

	function event(body: unknown, caller: Caller = {}): RequestEvent {
		return {
			locals: {
				db: getDb(),
				user: { id: userId, teamId, isSystemAdmin: false },
				session: { id: SESSION_ID, userId },
				capabilities: new Set<Capability>(caller.capabilities ?? ['settings.backup']),
				apiKey: null,
			},
			route: { id: '/api/admin/backup.setupEncryption' },
			cookies: {
				get: (name: string) => (name === STEP_UP_COOKIE ? caller.stepUpCookie : undefined),
			},
			getClientAddress: () => '203.0.113.9',
			request: new Request('http://localhost/api/admin/backup.setupEncryption', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
		} as unknown as RequestEvent;
	}

	/** The handler either answers or throws SvelteKit's `error()`. */
	async function answer(
		body: unknown,
		caller?: Caller
	): Promise<{ status: number; code?: string }> {
		try {
			const res = await POST(event(body, caller) as never);
			return { status: res.status };
		} catch (err) {
			const thrown = err as { status?: number; body?: { code?: string } };
			if (thrown.status === undefined) throw err;
			return { status: thrown.status, code: thrown.body?.code };
		}
	}

	const givePasskey = () =>
		getDb()
			.insert(webauthnCredentials)
			.values({
				userId,
				credentialId: `cred-${userId}`,
				publicKey: 'base64-public-key',
				counter: 0,
				name: 'Test key',
			});

	/** When the key was last written; `null` while none exists. Instance-wide setting. */
	const keyWrittenAt = async (): Promise<string | null> =>
		(await getBackupEncryptionStatus(getDb())).configuredAt;

	it('should refuse a caller without the backup capability before anything else', async () => {
		await givePasskey();
		const before = await keyWrittenAt();

		const res = await answer({ rotate: true }, { capabilities: [] });

		expect(res).toEqual({ status: 403 });
		expect(await keyWrittenAt()).toBe(before);
	});

	it('should ask a user with a factor to re-verify and write no key', async () => {
		await givePasskey();
		const before = await keyWrittenAt();

		const res = await answer({ rotate: true });

		expect(res).toEqual({ status: 403, code: 'step_up_required' });
		expect(await keyWrittenAt()).toBe(before);
	});

	it('should write the key once the session carries a valid step-up', async () => {
		await givePasskey();
		const before = await keyWrittenAt();

		const res = await answer(
			{ rotate: true },
			{ stepUpCookie: signStepUp(SESSION_ID, 'passkey') }
		);

		expect(res.status).toBe(200);
		expect(await keyWrittenAt()).not.toBe(before);
	});

	it('should still hand out the private key when the audit event cannot be written', async () => {
		// The key is already replaced at that point: failing here would leave a
		// key whose private half nobody was ever shown.
		const db = getDb();
		const insert = db.insert.bind(db);
		vi.spyOn(db, 'insert').mockImplementation(((table: unknown) => {
			if (table === auditEvents) throw Object.assign(new Error('gone'), { code: '08006' });
			return insert(table as never);
		}) as never);

		const res = await POST(event({ rotate: true }) as never);
		vi.restoreAllMocks();

		expect(res.status).toBe(200);
		const body = (await res.json()) as { data?: { privateKey?: string }; privateKey?: string };
		expect(body.data?.privateKey ?? body.privateKey).toBe(FAKE_PAIR.privateKey);
	});

	it('should not accept a step-up of another session', async () => {
		await givePasskey();

		const res = await answer(
			{ rotate: true },
			{ stepUpCookie: signStepUp('other-session', 'passkey') }
		);

		expect(res).toEqual({ status: 403, code: 'step_up_required' });
	});

	it('should let a user without any factor through (soft gate)', async () => {
		const res = await answer({ rotate: true });

		expect(res.status).toBe(200);
		expect(await keyWrittenAt()).not.toBeNull();
	});
});
