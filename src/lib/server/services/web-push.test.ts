/**
 * Web Push delivery against the real `web-push` library: encryption and VAPID
 * signing run for real, only the push service is unreachable. Guards the
 * library's import surface, which a mocked module would not.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createECDH, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { generateVAPIDKeys } from 'web-push';
import { config } from '#lib/server/config.ts';
import { webPushSubscriptions } from '#lib/server/db/schema/index.ts';
import { countSubscriptions, registerSubscription, sendPush } from './web-push';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';

type WebPushConfig = { publicKey: string; privateKey: string; subject: string };

/** A local port nothing listens on, so the delivery fails with a connection error. */
async function closedPort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

function browserKeys(): { p256dh: string; auth: string } {
	const ecdh = createECDH('prime256v1');
	ecdh.generateKeys();
	return {
		p256dh: ecdh.getPublicKey().toString('base64url'),
		auth: randomBytes(16).toString('base64url'),
	};
}

describe('web-push service (Integration)', () => {
	const { getDb } = useTestTransaction();
	const webPush = config.webPush as WebPushConfig;
	const original = { ...webPush };
	let userId: string;

	beforeAll(async () => {
		const { user } = await seedTestTeam('webpush-' + Date.now(), getDb());
		userId = user.id;
	});

	afterAll(() => {
		Object.assign(webPush, original);
	});

	it('should deliver nothing while VAPID is not configured', async () => {
		Object.assign(webPush, { publicKey: '', privateKey: '', subject: '' });

		const delivered = await sendPush(getDb(), userId, { title: 't', body: 'b' });

		expect(delivered).toBe(0);
	});

	it('should sign and send through the library and record a transport failure', async () => {
		const db = getDb();
		const keys = generateVAPIDKeys();
		Object.assign(webPush, { ...keys, subject: 'https://orimora.example/contact' });
		const endpoint = `https://127.0.0.1:${await closedPort()}/push/abc`;
		await registerSubscription(db, userId, { endpoint, keys: browserKeys() });

		const delivered = await sendPush(db, userId, { title: 'Hello', body: 'World' });

		expect(delivered).toBe(0);
		expect(await countSubscriptions(db, userId)).toBe(1);
		const row = takeFirst(
			await db
				.select()
				.from(webPushSubscriptions)
				.where(eq(webPushSubscriptions.endpoint, endpoint))
		);
		expect(row.lastErrorAt).toBeInstanceOf(Date);
		expect(row.lastErrorMessage).toMatch(/ECONNREFUSED|connect/i);
	});
});
