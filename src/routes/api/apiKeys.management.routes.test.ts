/**
 * The API-key management routes. The rules live in the service
 * (`api-key-management.test.ts`); these pin what only the route decides: a
 * browser session, the capability before the re-verification, the
 * re-verification itself, and the status a refusal becomes.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { apiKeys, collections, users, webauthnCredentials } from '#lib/server/db/schema/index.ts';
import { signStepUp, STEP_UP_COOKIE } from '#lib/server/auth/step-up.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { createApiKey } from '#lib/server/services/api-keys.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../tests/helpers/db';
import { POST as create } from './apiKeys.create/+server';
import { POST as revoke } from './apiKeys.revoke/+server';
import { POST as setRestrictedMode } from './apiKeys.setRestrictedMode/+server';
import { POST as setCollectionScopes } from './apiKeys.setCollectionScopes/+server';
import { POST as setDocumentOverride } from './apiKeys.setDocumentOverride/+server';
import { POST as removeDocumentOverride } from './apiKeys.removeDocumentOverride/+server';

const SESSION_ID = 'sess-key-routes';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

describe('API-key management routes', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let memberId: string;
	let keyId: string;
	let restrictedId: string;

	beforeEach(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('key-routes-' + Date.now(), db);
		teamId = seeded.team.id;
		memberId = takeFirst(
			await db
				.insert(users)
				.values({ email: `key-routes-${Date.now()}@example.com`, name: 'M', teamId })
				.returning()
		).id;
		keyId = (
			await createApiKey(db, memberId, teamId, 'Key', ['read'], { restrictedMode: true })
		).id;
		restrictedId = (
			await createCollection(db, { name: 'R', teamId, createdById: seeded.user.id })
		).id;
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedId));
	});

	interface Caller {
		capabilities?: Capability[];
		session?: boolean;
		stepUpCookie?: string;
	}

	function event(path: string, body: unknown, caller: Caller = {}): RequestEvent {
		return {
			locals: {
				db: getDb(),
				user: { id: memberId, teamId, isSystemAdmin: false },
				session:
					caller.session === false ? undefined : { id: SESSION_ID, userId: memberId },
				capabilities: new Set<Capability>(caller.capabilities ?? ['developer.api_key']),
				apiKey: null,
			},
			route: { id: `/api/${path}` },
			cookies: {
				get: (name: string) => (name === STEP_UP_COOKIE ? caller.stepUpCookie : undefined),
			},
			getClientAddress: () => '203.0.113.9',
			request: new Request(`http://localhost/api/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body),
			}),
		} as unknown as RequestEvent;
	}

	/** A handler either answers or throws SvelteKit's `error()`. */
	async function answer(
		handler: RequestHandler,
		path: string,
		body: unknown,
		caller?: Caller
	): Promise<{ status: number; code?: string }> {
		try {
			const res = await handler(event(path, body, caller) as never);
			return { status: res.status };
		} catch (err) {
			const thrown = err as { status?: number; body?: { code?: string } };
			if (thrown.status === undefined) throw err;
			return { status: thrown.status, code: thrown.body?.code };
		}
	}

	const routes = (): Array<[string, RequestHandler, unknown]> => [
		['apiKeys.create', create, { name: 'New' }],
		['apiKeys.revoke', revoke, { id: keyId }],
		['apiKeys.setRestrictedMode', setRestrictedMode, { keyId, restrictedMode: false }],
		['apiKeys.setCollectionScopes', setCollectionScopes, { keyId, scopes: [] }],
		[
			'apiKeys.setDocumentOverride',
			setDocumentOverride,
			{ keyId, documentId: MISSING_ID, access: 'read' },
		],
		[
			'apiKeys.removeDocumentOverride',
			removeDocumentOverride,
			{ keyId, documentId: MISSING_ID },
		],
	];

	const givePasskey = () =>
		getDb()
			.insert(webauthnCredentials)
			.values({
				userId: memberId,
				credentialId: `cred-${memberId}`,
				publicKey: 'base64-public-key',
				counter: 0,
				name: 'Test key',
			});

	const storedKey = async () =>
		takeFirst(await getDb().select().from(apiKeys).where(eq(apiKeys.id, keyId)));

	it('should refuse every route without a browser session', async () => {
		for (const [path, handler, body] of routes()) {
			expect(await answer(handler, path, body, { session: false }), path).toEqual({
				status: 401,
				code: undefined,
			});
		}
	});

	it('should refuse every route without developer.api_key', async () => {
		for (const [path, handler, body] of routes()) {
			const result = await answer(handler, path, body, { capabilities: [] });
			expect(result.status, path).toBe(403);
		}
		expect((await storedKey()).revokedAt).toBeNull();
	});

	describe('for a user with a second factor', () => {
		beforeEach(givePasskey);

		it('should ask to re-verify before creating a key or changing its reach', async () => {
			const changing = routes().filter(([path]) => path !== 'apiKeys.revoke');

			for (const [path, handler, body] of changing) {
				expect(await answer(handler, path, body), path).toEqual({
					status: 403,
					code: 'step_up_required',
				});
			}
			expect((await storedKey()).restrictedMode).toBe(true);
		});

		it('should ask the capability first, so nobody re-verifies in vain', async () => {
			const result = await answer(
				setRestrictedMode,
				'apiKeys.setRestrictedMode',
				{ keyId, restrictedMode: false },
				{ capabilities: [] }
			);

			expect(result.code).toBeUndefined();
		});

		it('should make the change once re-verified', async () => {
			const result = await answer(
				setRestrictedMode,
				'apiKeys.setRestrictedMode',
				{ keyId, restrictedMode: false },
				{ stepUpCookie: signStepUp(SESSION_ID, 'passkey') }
			);

			expect(result.status).toBe(200);
			expect((await storedKey()).restrictedMode).toBe(false);
		});

		it('should revoke without re-verification, since revoking only narrows', async () => {
			const result = await answer(revoke, 'apiKeys.revoke', { id: keyId });

			expect(result.status).toBe(200);
			expect((await storedKey()).revokedAt).not.toBeNull();
		});
	});

	describe('refusals', () => {
		it('should answer 404 for a key that is not the caller’s', async () => {
			const result = await answer(setRestrictedMode, 'apiKeys.setRestrictedMode', {
				keyId: MISSING_ID,
				restrictedMode: false,
			});

			expect(result.status).toBe(404);
		});

		it('should answer 409 for a folder-share token', async () => {
			const share = await createApiKey(getDb(), memberId, teamId, 'Share', ['read'], {
				restrictedMode: true,
				publishedOnly: true,
			});

			const result = await answer(setRestrictedMode, 'apiKeys.setRestrictedMode', {
				keyId: share.id,
				restrictedMode: false,
			});

			expect(result.status).toBe(409);
		});

		it('should answer 403 for a collection the caller cannot access', async () => {
			const result = await answer(setCollectionScopes, 'apiKeys.setCollectionScopes', {
				keyId,
				scopes: [{ collectionId: restrictedId, access: 'read' }],
			});

			expect(result.status).toBe(403);
		});

		it('should answer 404 for a document the caller cannot read', async () => {
			const result = await answer(setDocumentOverride, 'apiKeys.setDocumentOverride', {
				keyId,
				documentId: MISSING_ID,
				access: 'read',
			});

			expect(result.status).toBe(404);
		});

		it('should answer 400 for a malformed body', async () => {
			const result = await answer(setRestrictedMode, 'apiKeys.setRestrictedMode', {
				keyId: 'not-a-uuid',
				restrictedMode: false,
			});

			expect(result.status).toBe(400);
		});
	});

	it('should return the token once when creating a key', async () => {
		const res = await create(
			event('apiKeys.create', { name: 'New', scopes: ['read'] }) as never
		);

		expect(res.status).toBe(201);
		const { data } = (await res.json()) as { data: { token: string; name: string } };
		expect(data.name).toBe('New');
		expect(data.token.length).toBeGreaterThan(20);
	});
});
