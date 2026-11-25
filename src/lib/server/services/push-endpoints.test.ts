/**
 * "Senden an" push-endpoints service (internal/backlog/design-send-to.md). Compliance-
 * critical: it stores credentials and gates the send action on two-level auth, so
 * the secret handling + the ACL denial paths are explicitly tested. SSRF + queue
 * are mocked (real DNS / Redis out of scope here — covered by their own suites).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';

// SSRF guard does real DNS — stub it so synthetic *.example.com URLs validate,
// and so we can assert rejection deterministically.
vi.mock('#lib/server/utils/ssrf.ts', async () => {
	const actual = await vi.importActual<typeof import('#lib/server/utils/ssrf.ts')>(
		'#lib/server/utils/ssrf.ts'
	);
	return { ...actual, validateWebhookUrl: vi.fn().mockResolvedValue(undefined) };
});

// Don't enqueue to Redis in unit tests — assert the producer was called instead.
const queuePushDelivery = vi.fn().mockResolvedValue(undefined);
vi.mock('#lib/server/queues/index.ts', () => ({ queuePushDelivery }));

import {
	createPushEndpoint,
	listPushEndpoints,
	loadPushEndpointSecretById,
	sendDocumentToEndpoint,
	toggleAutoSend,
	listAutoSendEndpointIds,
	updatePushEndpoint,
} from './push-endpoints';
import { validateWebhookUrl, SsrfError } from '#lib/server/utils/ssrf.ts';
import { AccessDeniedError } from './access-control';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../tests/helpers/db';
import { pushEndpoints, pushAutoSends } from '#lib/server/db/schema/index.ts';
import type { ServiceActor } from './access-control';

describe('Push endpoints / "Senden an" (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let documentId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('push-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Docs', teamId, createdById: userId });
		const doc = await createDocument(db, {
			title: 'Hello',
			teamId,
			createdById: userId,
			collectionId: col.id,
		});
		documentId = doc.id;
	});

	/** Owner of the document + document.send → passes both auth levels. */
	function sender(): ServiceActor {
		return makeTestActor({ userId, teamId, capabilities: ['document.send'] });
	}

	async function makeEndpoint(label = 'n8n') {
		return createPushEndpoint(getDb(), teamId, userId, {
			label,
			url: 'https://hooks.example.com/x',
			secret: 'test-very-long-shared-secret-1234567890',
		});
	}

	it('stores the secret encrypted, returns it once, and never lists it', async () => {
		const db = getDb();
		const { endpoint, secret } = await makeEndpoint('store-test');
		expect(secret).toBe('test-very-long-shared-secret-1234567890');
		expect(endpoint).not.toHaveProperty('secretEncrypted');
		expect(endpoint).not.toHaveProperty('secret');

		// At rest it is ciphertext (not the plaintext), and decrypts back via the API.
		const [row] = await db
			.select({ enc: pushEndpoints.secretEncrypted })
			.from(pushEndpoints)
			.where(eq(pushEndpoints.id, endpoint.id));
		expect(row!.enc).toBeTruthy();
		expect(row!.enc).not.toContain('a-very-long-shared-secret');
		expect(await loadPushEndpointSecretById(db, endpoint.id)).toBe(secret);

		const listed = await listPushEndpoints(db, teamId);
		for (const e of listed) expect(e).not.toHaveProperty('secret');
	});

	it('rejects an endpoint URL that fails SSRF validation', async () => {
		vi.mocked(validateWebhookUrl).mockRejectedValueOnce(
			new SsrfError('PRIVATE_IP', 'resolves to private address: 10.0.0.1')
		);
		await expect(
			createPushEndpoint(getDb(), teamId, userId, {
				label: 'bad',
				url: 'https://evil.example.com',
			})
		).rejects.toBeInstanceOf(SsrfError);
	});

	it('queues a manual send for an owner holding document.send', async () => {
		const db = getDb();
		const { endpoint } = await makeEndpoint('send-ok');
		queuePushDelivery.mockClear();
		await sendDocumentToEndpoint(db, sender(), documentId, endpoint.id);
		expect(queuePushDelivery).toHaveBeenCalledWith(
			expect.objectContaining({ endpointId: endpoint.id, documentId, trigger: 'manual' })
		);
	});

	it('rejects send without the document.send capability (NO_CAPABILITY)', async () => {
		const db = getDb();
		const { endpoint } = await makeEndpoint('send-nocap');
		const noCap = makeTestActor({ userId, teamId, capabilities: [] });
		await expect(
			sendDocumentToEndpoint(db, noCap, documentId, endpoint.id)
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('rejects send to a disabled (auto-paused) endpoint', async () => {
		const db = getDb();
		const { endpoint } = await makeEndpoint('send-disabled');
		await updatePushEndpoint(db, teamId, endpoint.id, userId, { enabled: false });
		await expect(
			sendDocumentToEndpoint(db, sender(), documentId, endpoint.id)
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('rejects send to an endpoint from another team (NOT_FOUND, no enumeration)', async () => {
		const db = getDb();
		const other = await seedTestTeam('push-other-' + Date.now(), db);
		const foreign = await createPushEndpoint(db, other.team.id, other.user.id, {
			label: 'foreign',
			url: 'https://hooks.example.com/y',
		});
		await expect(
			sendDocumentToEndpoint(db, sender(), documentId, foreign.endpoint.id)
		).rejects.toBeInstanceOf(AccessDeniedError);
	});

	it('toggles auto-on-publish opt-in on and off', async () => {
		const db = getDb();
		const { endpoint } = await makeEndpoint('auto');
		await toggleAutoSend(db, sender(), documentId, endpoint.id, true);
		expect(await listAutoSendEndpointIds(db, sender(), documentId)).toContain(endpoint.id);

		// Idempotent re-enable (unique constraint, ON CONFLICT DO NOTHING).
		await toggleAutoSend(db, sender(), documentId, endpoint.id, true);
		const rows = await db
			.select({ id: pushAutoSends.id })
			.from(pushAutoSends)
			.where(eq(pushAutoSends.endpointId, endpoint.id));
		expect(rows).toHaveLength(1);

		await toggleAutoSend(db, sender(), documentId, endpoint.id, false);
		expect(await listAutoSendEndpointIds(db, sender(), documentId)).not.toContain(endpoint.id);
	});

	it('rejects listing auto-sends for a document the actor cannot read (PR-M-1: no capability-only IDOR)', async () => {
		const db = getDb();
		// A foreign-team actor that HOLDS document.send must still not be able to
		// list another team's document's auto-send config — capability alone is
		// not enough; the read-level resource check denies it (NOT_FOUND).
		const other = await seedTestTeam('push-list-idor-' + Date.now(), db);
		const foreignSender = makeTestActor({
			userId: other.user.id,
			teamId: other.team.id,
			capabilities: ['document.send'],
		});
		await expect(listAutoSendEndpointIds(db, foreignSender, documentId)).rejects.toBeInstanceOf(
			AccessDeniedError
		);
	});

	it('rejects auto-send toggle without the capability (NO_CAPABILITY)', async () => {
		const db = getDb();
		const { endpoint } = await makeEndpoint('auto-nocap');
		const noCap = makeTestActor({ userId, teamId, capabilities: [] });
		await expect(
			toggleAutoSend(db, noCap, documentId, endpoint.id, true)
		).rejects.toBeInstanceOf(AccessDeniedError);
	});
});
