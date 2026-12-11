/**
 * Managing API keys. Every way to create a key or change its reach goes
 * through these use cases and meets the same rules: the capability, the
 * actor's own live key, no editing of folder-share tokens, no grant beyond
 * what the actor reaches, and a change that is visible at once and audited.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
	apiKeys,
	auditEvents,
	collectionPermissions,
	collections,
	users,
} from '#lib/server/db/schema/index.ts';
import { AuthzError } from '#lib/server/errors.ts';
import { clearAllMcpAccessMaps, getCachedAccessMap } from '#lib/server/mcp/access-map-store.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import type { ServiceActor } from './access-control';
import {
	getCollectionScopes,
	getDocumentOverrides,
	loadAccessMap,
	resolveCollectionAccess,
} from './api-key-access';
import {
	createKey,
	describeKeyCollectionAccess,
	removeKeyDocumentOverride,
	revokeKey,
	setKeyCollectionAccess,
	setKeyDocumentOverride,
	setKeyRestrictedMode,
	type KeyManagementContext,
} from './api-key-management';
import { createApiKey, validateApiKey } from './api-keys';
import { createCollection, deleteCollection } from './collections';
import { createDocument } from './documents';

const MANAGE: Capability = 'developer.api_key';

describe('API key management (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminId: string;
	let memberId: string;
	let otherMemberId: string;
	let openId: string;
	let restrictedId: string;
	let restrictedDocId: string;
	let openDocId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('key-mgmt-' + Date.now(), db);
		teamId = seeded.team.id;
		adminId = seeded.user.id;
		const insertMember = async (label: string) =>
			takeFirst(
				await db
					.insert(users)
					.values({ email: `${label}-${Date.now()}@example.com`, name: label, teamId })
					.returning()
			).id;
		memberId = await insertMember('member');
		otherMemberId = await insertMember('other');

		openId = (await createCollection(db, { name: 'Open', teamId, createdById: adminId })).id;
		restrictedId = (
			await createCollection(db, { name: 'Restricted', teamId, createdById: adminId })
		).id;
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedId));
		const doc = (collectionId: string, title: string) =>
			createDocument(db, { title, teamId, createdById: adminId, collectionId });
		openDocId = (await doc(openId, 'Open doc')).id;
		restrictedDocId = (await doc(restrictedId, 'Restricted doc')).id;
	}, 30_000);

	const actorFor = (userId: string, capabilities: Capability[] = [MANAGE]): ServiceActor => ({
		userId,
		teamId,
		isSystemAdmin: false,
		capabilities: new Set(capabilities),
	});
	const as = (userId: string, capabilities: Capability[] = [MANAGE]): KeyManagementContext => ({
		actor: actorFor(userId, capabilities),
		ipAddress: '203.0.113.7',
	});
	const member = () => as(memberId);

	async function memberKey(restrictedMode = true): Promise<string> {
		return (
			await createApiKey(getDb(), memberId, teamId, 'Key', ['read', 'write'], {
				restrictedMode,
			})
		).id;
	}
	const keyRow = async (keyId: string) =>
		takeFirst(await getDb().select().from(apiKeys).where(eq(apiKeys.id, keyId)));
	const auditActions = async (keyId: string) =>
		(await getDb().select().from(auditEvents).where(eq(auditEvents.resourceId, keyId))).map(
			(event) => event.action
		);
	async function giveMemberAccessToRestricted(): Promise<void> {
		await getDb().insert(collectionPermissions).values({
			collectionId: restrictedId,
			teamId,
			userId: memberId,
			permission: 'read_write',
		});
	}
	async function takeMemberAccessToRestricted(): Promise<void> {
		await getDb()
			.delete(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, restrictedId),
					eq(collectionPermissions.userId, memberId)
				)
			);
	}

	// The file shares one transaction: every case starts from the same access.
	beforeEach(async () => {
		clearAllMcpAccessMaps();
		await takeMemberAccessToRestricted();
	});

	describe('the capability', () => {
		it('should refuse every use case without developer.api_key', async () => {
			const db = getDb();
			const keyId = await memberKey();
			const without = as(memberId, []);
			const documentId = openDocId;

			const attempts = [
				() => createKey(db, without, { name: 'New', reach: 'all' }),
				() => revokeKey(db, without, keyId),
				() => setKeyRestrictedMode(db, without, { keyId, restrictedMode: false }),
				() => setKeyCollectionAccess(db, without, { keyId, grants: [] }),
				() => setKeyDocumentOverride(db, without, { keyId, documentId, access: 'read' }),
				() => removeKeyDocumentOverride(db, without, { keyId, documentId }),
			];

			for (const attempt of attempts) {
				await expect(attempt()).rejects.toBeInstanceOf(AuthzError);
			}
			expect((await keyRow(keyId)).restrictedMode).toBe(true);
		});
	});

	describe('createKey', () => {
		it('should create a key that reaches whatever its owner reaches', async () => {
			const db = getDb();

			const result = await createKey(db, member(), { name: 'Everything', reach: 'all' });

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect((await validateApiKey(db, result.key.token))?.restrictedMode).toBe(false);
		});

		it('should create a key limited to the selected collections', async () => {
			const db = getDb();

			const result = await createKey(db, member(), {
				name: 'Selected',
				scopes: ['read'],
				reach: [{ collectionId: openId, access: 'read' }],
			});

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const validated = (await validateApiKey(db, result.key.token))!;
			expect(validated.restrictedMode).toBe(true);
			const map = await loadAccessMap(db, validated);
			expect(resolveCollectionAccess(map, openId)).toBe('read');
			expect(resolveCollectionAccess(map, restrictedId)).toBe('none');
		});

		it('should belong to the actor', async () => {
			const result = await createKey(getDb(), member(), { name: 'Mine', reach: 'all' });

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const row = await keyRow(result.key.id);
			expect(row.userId).toBe(memberId);
			expect(row.teamId).toBe(teamId);
		});

		it('should create no key when a grant is beyond the actor', async () => {
			const db = getDb();
			const before = (await db.select().from(apiKeys).where(eq(apiKeys.userId, memberId)))
				.length;

			const result = await createKey(db, member(), {
				name: 'Too much',
				reach: [
					{ collectionId: openId, access: 'read' },
					{ collectionId: restrictedId, access: 'read_write' },
				],
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'collection_not_allowed' } });
			expect(
				await db.select().from(apiKeys).where(eq(apiKeys.userId, memberId))
			).toHaveLength(before);
		});

		it('should refuse a key limited to no collection', async () => {
			const result = await createKey(getDb(), member(), {
				name: 'Nothing',
				reach: [{ collectionId: openId, access: 'none' }],
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'no_collections' } });
		});

		it('should record the creation without the token', async () => {
			const db = getDb();

			const result = await createKey(db, member(), {
				name: 'Audited',
				reach: [{ collectionId: openId, access: 'read' }],
			});

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const event = takeFirst(
				await db.select().from(auditEvents).where(eq(auditEvents.resourceId, result.key.id))
			);
			expect(event.action).toBe('api_key.create');
			expect(event.metadata).toMatchObject({ restrictedMode: true, collectionCount: 1 });
			expect(JSON.stringify(event)).not.toContain(result.key.token);
		});
	});

	describe('whose key', () => {
		it("should not find another user's key", async () => {
			const keyId = await memberKey();

			const result = await setKeyRestrictedMode(getDb(), as(otherMemberId), {
				keyId,
				restrictedMode: false,
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'key_not_found' } });
			expect((await keyRow(keyId)).restrictedMode).toBe(true);
		});

		it('should not find a revoked key', async () => {
			const db = getDb();
			const keyId = await memberKey();
			await revokeKey(db, member(), keyId);

			const result = await setKeyRestrictedMode(db, member(), {
				keyId,
				restrictedMode: false,
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'key_not_found' } });
		});
	});

	describe('a folder-share token', () => {
		async function shareToken(): Promise<string> {
			return (
				await createApiKey(getDb(), memberId, teamId, 'Share', ['read'], {
					restrictedMode: true,
					publishedOnly: true,
				})
			).id;
		}

		it('should not be switched to unrestricted', async () => {
			const keyId = await shareToken();

			const result = await setKeyRestrictedMode(getDb(), member(), {
				keyId,
				restrictedMode: false,
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'share_token' } });
			expect((await keyRow(keyId)).restrictedMode).toBe(true);
		});

		it('should not be given collections or documents', async () => {
			const db = getDb();
			const keyId = await shareToken();
			const share = { ok: false, refusal: { reason: 'share_token' } };

			expect(
				await setKeyCollectionAccess(db, member(), {
					keyId,
					grants: [{ collectionId: openId, access: 'read' }],
				})
			).toEqual(share);
			expect(
				await setKeyDocumentOverride(db, member(), {
					keyId,
					documentId: openDocId,
					access: 'read',
				})
			).toEqual(share);
			expect(await getCollectionScopes(db, keyId)).toEqual([]);
		});

		it('should still be revocable', async () => {
			const keyId = await shareToken();

			expect(await revokeKey(getDb(), member(), keyId)).toEqual({ ok: true });
			expect((await keyRow(keyId)).revokedAt).not.toBeNull();
		});
	});

	describe('setKeyRestrictedMode', () => {
		it('should take effect for the next MCP call instead of after the cache expires', async () => {
			const db = getDb();
			const keyId = await memberKey(false);
			const load = async () => loadAccessMap(db, (await keyRow(keyId)) as never);
			expect((await getCachedAccessMap(teamId, keyId, load)).restrictedMode).toBe(false);

			await setKeyRestrictedMode(db, member(), { keyId, restrictedMode: true });

			expect((await getCachedAccessMap(teamId, keyId, load)).restrictedMode).toBe(true);
		});

		it('should record the change', async () => {
			const keyId = await memberKey();

			await setKeyRestrictedMode(getDb(), member(), { keyId, restrictedMode: false });

			expect(await auditActions(keyId)).toContain('api_key.set_restricted_mode');
		});
	});

	describe('setKeyCollectionAccess', () => {
		it('should replace the stored grants', async () => {
			const db = getDb();
			const keyId = await memberKey();

			const result = await setKeyCollectionAccess(db, member(), {
				keyId,
				grants: [{ collectionId: openId, access: 'read_write' }],
			});

			expect(result).toEqual({ ok: true });
			expect(await getCollectionScopes(db, keyId)).toEqual([
				{ collectionId: openId, access: 'read_write' },
			]);
		});

		it('should refuse a collection the actor cannot access, and change nothing', async () => {
			const db = getDb();
			const keyId = await memberKey();

			const result = await setKeyCollectionAccess(db, member(), {
				keyId,
				grants: [{ collectionId: restrictedId, access: 'read' }],
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'collection_not_allowed' } });
			expect(await getCollectionScopes(db, keyId)).toEqual([]);
		});

		describe('after the actor lost access to a granted collection', () => {
			async function keyWithStaleGrant(): Promise<string> {
				const db = getDb();
				await giveMemberAccessToRestricted();
				const keyId = await memberKey();
				await setKeyCollectionAccess(db, member(), {
					keyId,
					grants: [
						{ collectionId: openId, access: 'read' },
						{ collectionId: restrictedId, access: 'read_write' },
					],
				});
				await takeMemberAccessToRestricted();
				return keyId;
			}

			it('should report the grant as unavailable without naming the collection', async () => {
				const keyId = await keyWithStaleGrant();

				const access = await describeKeyCollectionAccess(
					getDb(),
					actorFor(memberId),
					keyId
				);

				expect(access).toEqual({
					grants: [{ collectionId: openId, access: 'read' }],
					unavailableCount: 1,
				});
			});

			it('should save the remaining grants and drop the unavailable one', async () => {
				const db = getDb();
				const keyId = await keyWithStaleGrant();
				const { grants } = await describeKeyCollectionAccess(db, actorFor(memberId), keyId);

				const result = await setKeyCollectionAccess(db, member(), {
					keyId,
					grants: grants.map((grant) => ({ ...grant, access: 'read_write' as const })),
				});

				expect(result).toEqual({ ok: true });
				expect(await getCollectionScopes(db, keyId)).toEqual([
					{ collectionId: openId, access: 'read_write' },
				]);
			});

			it('should not come back when the actor regains access after a save', async () => {
				const db = getDb();
				const keyId = await keyWithStaleGrant();
				const { grants } = await describeKeyCollectionAccess(db, actorFor(memberId), keyId);
				await setKeyCollectionAccess(db, member(), { keyId, grants });

				await giveMemberAccessToRestricted();

				const map = await loadAccessMap(db, (await keyRow(keyId)) as never);
				expect(resolveCollectionAccess(map, restrictedId)).toBe('none');
			});
		});

		it('should report a grant on a deleted collection as unavailable', async () => {
			const db = getDb();
			const gone = await createCollection(db, { name: 'Gone', teamId, createdById: adminId });
			const keyId = await memberKey();
			await setKeyCollectionAccess(db, member(), {
				keyId,
				grants: [{ collectionId: gone.id, access: 'read' }],
			});
			await deleteCollection(db, gone.id, teamId);

			const access = await describeKeyCollectionAccess(db, actorFor(memberId), keyId);

			expect(access).toEqual({ grants: [], unavailableCount: 1 });
		});
	});

	describe('document overrides', () => {
		it('should set and remove an override for a document the actor can read', async () => {
			const db = getDb();
			const keyId = await memberKey();

			const set = await setKeyDocumentOverride(db, member(), {
				keyId,
				documentId: openDocId,
				access: 'read',
			});
			const stored = await getDocumentOverrides(db, keyId);
			const removed = await removeKeyDocumentOverride(db, member(), {
				keyId,
				documentId: openDocId,
			});

			expect(set).toEqual({ ok: true });
			expect(stored).toEqual([{ documentId: openDocId, access: 'read' }]);
			expect(removed).toEqual({ ok: true });
			expect(await getDocumentOverrides(db, keyId)).toEqual([]);
		});

		it('should answer for an unreadable document as for a missing one', async () => {
			const db = getDb();
			const keyId = await memberKey();

			const result = await setKeyDocumentOverride(db, member(), {
				keyId,
				documentId: restrictedDocId,
				access: 'read',
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'document_not_found' } });
			expect(await getDocumentOverrides(db, keyId)).toEqual([]);
		});

		it('should refuse a document of another team', async () => {
			const db = getDb();
			const other = await seedTestTeam('key-mgmt-other-' + Date.now(), db);
			const foreign = await createDocument(db, {
				title: 'Foreign',
				teamId: other.team.id,
				createdById: other.user.id,
			});
			const keyId = await memberKey();

			const result = await setKeyDocumentOverride(db, member(), {
				keyId,
				documentId: foreign.id,
				access: 'none',
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'document_not_found' } });
		});
	});

	describe('revokeKey', () => {
		it('should revoke the key and record it', async () => {
			const keyId = await memberKey();

			const result = await revokeKey(getDb(), member(), keyId);

			expect(result).toEqual({ ok: true });
			expect((await keyRow(keyId)).revokedAt).not.toBeNull();
			expect(await auditActions(keyId)).toContain('api_key.revoke');
		});

		it("should not revoke another user's key", async () => {
			const keyId = await memberKey();

			const result = await revokeKey(getDb(), as(otherMemberId), keyId);

			expect(result).toEqual({ ok: false, refusal: { reason: 'key_not_found' } });
			expect((await keyRow(keyId)).revokedAt).toBeNull();
		});
	});
});
