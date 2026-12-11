/**
 * The reach of a request: the key's grants and what its owner may do, decided
 * together. Each case fixes one of the two and varies the other, since
 * checking only one side is the bug this module exists to prevent (AK-H-1).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { collectionPermissions, collections, users } from '#lib/server/db/schema/index.ts';
import { bootstrapTeamGroups } from '#lib/server/setup/bootstrapSystemGroups.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import type { ReadAccessContext, ServiceActor } from './access-control';
import type { AccessMap } from './api-key-access';
import { reachOf } from './api-key-reach';
import { loadUserCapabilities } from './capabilities';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { ensureGroupMembership } from './system-group-membership';

type Grant = 'none' | 'read' | 'read_write';
type Doc = { id: string; collectionId: string | null; createdById: string | null };

describe('API key reach (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let member: ServiceActor;
	let admin: ServiceActor;
	let openId: string;
	/** Restricted; the member may only read it. */
	let readOnlyId: string;
	/** Restricted; the member was not given it. */
	let closedId: string;
	let openDoc: Doc;
	let readOnlyDoc: Doc;
	let closedDoc: Doc;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('key-reach-' + Date.now(), db);
		teamId = seeded.team.id;
		await bootstrapTeamGroups(db, teamId);
		const memberRow = takeFirst(
			await db
				.insert(users)
				.values({ email: `reach-${Date.now()}@example.com`, name: 'Member', teamId })
				.returning()
		);
		await ensureGroupMembership(db, { teamId, userId: memberRow.id, defaultGroup: 'Editors' });
		member = {
			userId: memberRow.id,
			teamId,
			isSystemAdmin: false,
			capabilities: await loadUserCapabilities(db, memberRow.id, teamId),
		};
		admin = { userId: seeded.user.id, teamId, isSystemAdmin: true, capabilities: new Set() };

		const collection = async (name: string, restricted: boolean) => {
			const created = await createCollection(db, { name, teamId, createdById: admin.userId });
			if (restricted) {
				await db
					.update(collections)
					.set({ isRestricted: true })
					.where(eq(collections.id, created.id));
			}
			const doc = await createDocument(db, {
				title: `${name} doc`,
				teamId,
				createdById: admin.userId,
				collectionId: created.id,
			});
			return {
				id: created.id,
				doc: { id: doc.id, collectionId: created.id, createdById: admin.userId },
			};
		};
		({ id: openId, doc: openDoc } = await collection('Open', false));
		({ id: readOnlyId, doc: readOnlyDoc } = await collection('Read only', true));
		({ id: closedId, doc: closedDoc } = await collection('Closed', true));
		await db.insert(collectionPermissions).values({
			collectionId: readOnlyId,
			teamId,
			userId: member.userId,
			permission: 'read_only',
		});
	}, 30_000);

	const unrestricted = (): AccessMap => ({
		restrictedMode: false,
		apiKeyId: 'key',
		collections: new Map(),
		documents: new Map(),
	});
	const limitedTo = (
		grants: Record<string, Grant>,
		documents: Record<string, Grant> = {}
	): AccessMap => ({
		restrictedMode: true,
		apiKeyId: 'key',
		collections: new Map(Object.entries(grants)),
		documents: new Map(Object.entries(documents)),
	});
	const reach = (owner: ServiceActor, map: AccessMap | null) => reachOf(getDb(), owner, map);

	describe('a browser session (no key)', () => {
		it('should reach what the user may do, and no more', async () => {
			const session = reach(member, null);

			expect(await session.canReadDocument(openDoc)).toBe(true);
			expect(await session.canWriteDocument(openDoc)).toBe(true);
			expect(await session.canReadDocument(readOnlyDoc)).toBe(true);
			expect(await session.canWriteDocument(readOnlyDoc)).toBe(false);
			expect(await session.canReadDocument(closedDoc)).toBe(false);
			expect(session.limitedToCollections).toBe(false);
		});
	});

	describe('a key without limits', () => {
		it('should not reach a collection its owner was not given (AK-H-1)', async () => {
			const key = reach(member, unrestricted());

			expect(await key.canReadDocument(closedDoc)).toBe(false);
			expect(await key.canWriteDocument(closedDoc)).toBe(false);
			expect(await key.canReadCollection(closedId)).toBe(false);
			expect(await key.canWriteCollection(closedId)).toBe(false);
		});

		it('should not write where its owner may only read', async () => {
			const key = reach(member, unrestricted());

			expect(await key.canReadDocument(readOnlyDoc)).toBe(true);
			expect(await key.canWriteDocument(readOnlyDoc)).toBe(false);
			expect(await key.canWriteCollection(readOnlyId)).toBe(false);
		});

		it('should reach everything for an admin owner', async () => {
			const key = reach(admin, unrestricted());

			expect(await key.canWriteDocument(closedDoc)).toBe(true);
			expect(await key.canWriteCollection(closedId)).toBe(true);
		});
	});

	describe('a key limited to collections', () => {
		it('should reach only the granted collections, at the granted level', async () => {
			const key = reach(admin, limitedTo({ [openId]: 'read', [closedId]: 'read_write' }));

			expect(await key.canReadDocument(openDoc)).toBe(true);
			expect(await key.canWriteDocument(openDoc)).toBe(false);
			expect(await key.canWriteCollection(openId)).toBe(false);
			expect(await key.canWriteDocument(closedDoc)).toBe(true);
			expect(await key.canReadDocument(readOnlyDoc)).toBe(false);
			expect(await key.canReadCollection(readOnlyId)).toBe(false);
			expect(key.limitedToCollections).toBe(true);
		});

		it('should gain nothing from a grant its owner does not hold', async () => {
			const key = reach(member, limitedTo({ [closedId]: 'read_write' }));

			expect(await key.canReadDocument(closedDoc)).toBe(false);
			expect(await key.canWriteCollection(closedId)).toBe(false);
		});

		it('should let a document override win over the collection grant', async () => {
			const key = reach(
				admin,
				limitedTo(
					{ [openId]: 'read_write' },
					{ [openDoc.id]: 'none', [closedDoc.id]: 'read' }
				)
			);

			expect(await key.canReadDocument(openDoc)).toBe(false);
			expect(await key.canReadDocument(closedDoc)).toBe(true);
			expect(await key.canWriteDocument(closedDoc)).toBe(false);
		});

		it('should not reach a document without a collection', async () => {
			const key = reach(admin, limitedTo({ [openId]: 'read_write' }));
			const unfiled = { id: openDoc.id, collectionId: null, createdById: admin.userId };

			expect(await key.canReadDocument(unfiled)).toBe(false);
		});
	});

	describe('listed', () => {
		const rows = () => [openDoc, readOnlyDoc, closedDoc];

		it('should hand the owner to the query and apply the grants to its result', async () => {
			const key = reach(member, limitedTo({ [openId]: 'read', [closedId]: 'read' }));
			let handed: ReadAccessContext | undefined;

			const result = await key.listed(async (access) => {
				handed = access;
				return rows();
			});

			expect(handed).toMatchObject({ userId: member.userId, teamId, isSystemAdmin: false });
			expect(result.map((doc) => doc.id)).toEqual([openDoc.id, closedDoc.id]);
		});

		it('should keep every row for a session or a key without limits', async () => {
			expect(await reach(member, null).listed(async () => rows())).toHaveLength(3);
			expect(await reach(member, unrestricted()).listed(async () => rows())).toHaveLength(3);
		});
	});

	describe('collections', () => {
		it('should list what the owner sees, narrowed by the grants', async () => {
			const everything = await reach(member, unrestricted()).collections();
			const limited = await reach(
				member,
				limitedTo({
					[openId]: 'read',
					[readOnlyId]: 'read_write',
					[closedId]: 'read_write',
				})
			).collections();

			expect(everything.map((c) => c.id).sort()).toEqual([openId, readOnlyId].sort());
			expect(limited.map((c) => c.id).sort()).toEqual([openId, readOnlyId].sort());
		});
	});
});
