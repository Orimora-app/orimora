/**
 * Defense-in-Depth tests for `setPermission` (closes F-02-009).
 *
 * The legacy `permissions.set/remove/list` cookie routes were removed in the
 * same change set, but the underlying `setPermission` service stays — used by
 * tests today and reserved for the eventual ACL admin surface. The hardened
 * service must refuse to mutate when the resource does not belong to the
 * caller's team, even if a future caller (re-introduced route, MCP tool,
 * background job) skips the route-layer pre-check.
 *
 * What we DON'T test here:
 *   - Effective-permission resolution (`getEffectiveDocumentPermission`,
 *     `getEffectiveCollectionPermission`) — covered exhaustively in
 *     `access-control.test.ts` via `assertResourceAccess`.
 *   - Cap mapping — covered in `policies/index.test.ts`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, and } from 'drizzle-orm';
import {
	getEffectiveCollectionPermission,
	getEffectiveCollectionPermissionsBulk,
	getEffectiveDocumentPermission,
	getEffectiveDocumentPermissionsBulk,
	setPermission,
} from './permissions';
import { createDocument } from './documents';
import { createCollection } from './collections';
import { addGroupMember, createGroup } from './groups';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import {
	collectionPermissions,
	collections,
	documentPermissions,
	documents,
	users,
} from '#lib/server/db/schema/index.ts';

describe('Permissions Service — Defense-in-Depth (F-02-009)', () => {
	const { getDb } = useTestTransaction();
	let teamA: string;
	let userA: string;
	let collectionA: string;
	let teamB: string;
	let userB: string;
	let collectionB: string;

	beforeAll(async () => {
		const db = getDb();
		const a = await seedTestTeam('perm-A-' + Date.now(), db);
		teamA = a.team.id;
		userA = a.user.id;
		const colA = await createCollection(db, {
			name: 'Team A Col',
			teamId: teamA,
			createdById: userA,
		});
		collectionA = colA.id;

		const b = await seedTestTeam('perm-B-' + Date.now(), db);
		teamB = b.team.id;
		userB = b.user.id;
		const colB = await createCollection(db, {
			name: 'Team B Col',
			teamId: teamB,
			createdById: userB,
		});
		collectionB = colB.id;
	});

	it('returns false (no-op) when collection does not belong to the team', async () => {
		const db = getDb();
		const written = await setPermission(db, teamA, {
			resourceType: 'collection',
			resourceId: collectionB, // foreign team
			userId: userA,
			permission: 'read_write',
		});
		expect(written).toBe(false);

		const rows = await db
			.select({ id: collectionPermissions.id })
			.from(collectionPermissions)
			.where(eq(collectionPermissions.collectionId, collectionB));
		expect(rows).toEqual([]);
	});

	it('returns false (no-op) when document does not belong to the team', async () => {
		const db = getDb();
		const docB = await createDocument(db, {
			title: 'Foreign Doc',
			teamId: teamB,
			createdById: userB,
			collectionId: collectionB,
		});

		const written = await setPermission(db, teamA, {
			resourceType: 'document',
			resourceId: docB.id, // foreign team
			userId: userA,
			permission: 'read_write',
		});
		expect(written).toBe(false);

		const rows = await db
			.select({ id: documentPermissions.id })
			.from(documentPermissions)
			.where(eq(documentPermissions.documentId, docB.id));
		expect(rows).toEqual([]);
	});

	it('returns false (no-op) when document is soft-deleted (trash)', async () => {
		// Trashed docs are conceptually "gone"; ACL writes against them are a
		// red flag (race / replay) and must not silently land in the table.
		const db = getDb();
		const doc = await createDocument(db, {
			title: 'Trashed Doc',
			teamId: teamA,
			createdById: userA,
			collectionId: collectionA,
		});
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));

		const written = await setPermission(db, teamA, {
			resourceType: 'document',
			resourceId: doc.id,
			userId: userA,
			permission: 'read_write',
		});
		expect(written).toBe(false);

		const rows = await db
			.select({ id: documentPermissions.id })
			.from(documentPermissions)
			.where(eq(documentPermissions.documentId, doc.id));
		expect(rows).toEqual([]);
	});

	it('returns true and writes a row when collection is in the team (happy path)', async () => {
		const db = getDb();
		const written = await setPermission(db, teamA, {
			resourceType: 'collection',
			resourceId: collectionA,
			userId: userA,
			permission: 'read_only',
		});
		expect(written).toBe(true);

		const rows = await db
			.select({
				teamId: collectionPermissions.teamId,
				permission: collectionPermissions.permission,
			})
			.from(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionA),
					eq(collectionPermissions.userId, userA)
				)
			);
		expect(rows).toEqual([{ teamId: teamA, permission: 'read_only' }]);
	});

	it('updates an existing row in-place (UPDATE-path also pins teamId)', async () => {
		const db = getDb();
		// First call creates the row.
		await setPermission(db, teamA, {
			resourceType: 'collection',
			resourceId: collectionA,
			userId: userA,
			permission: 'read_only',
		});
		// Second call upgrades — must hit the UPDATE branch (not duplicate-INSERT).
		const written = await setPermission(db, teamA, {
			resourceType: 'collection',
			resourceId: collectionA,
			userId: userA,
			permission: 'admin',
		});
		expect(written).toBe(true);

		const rows = await db
			.select({ permission: collectionPermissions.permission })
			.from(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionA),
					eq(collectionPermissions.userId, userA)
				)
			);
		expect(rows.length).toBe(1);
		expect(rows[0]!.permission).toBe('admin');
	});

	it('per-document permission is correctly resolved after set', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			title: 'Resolved Perm',
			teamId: teamA,
			createdById: userA,
			collectionId: collectionA,
		});
		await setPermission(db, teamA, {
			resourceType: 'document',
			resourceId: doc.id,
			userId: userA,
			permission: 'read_write',
		});

		const eff = await getEffectiveDocumentPermission(db, userA, teamA, doc.id);
		expect(eff).toBe('read_write');
	});

	// ── Coverage gap closures (F-02-015) ─────────────────────────────────────

	it('writes a group-ACL row when groupId is supplied (no userId)', async () => {
		const db = getDb();
		const group = await createGroup(db, teamA, userA, {
			name: 'PermGroupA-' + Date.now(),
		});

		const written = await setPermission(db, teamA, {
			resourceType: 'collection',
			resourceId: collectionA,
			groupId: group.id,
			permission: 'read_write',
		});
		expect(written).toBe(true);

		const rows = await db
			.select({
				userId: collectionPermissions.userId,
				groupId: collectionPermissions.groupId,
				permission: collectionPermissions.permission,
			})
			.from(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionA),
					eq(collectionPermissions.groupId, group.id)
				)
			);
		expect(rows).toEqual([{ userId: null, groupId: group.id, permission: 'read_write' }]);
	});

	it('document inherits collection permission when no direct doc-ACL exists', async () => {
		const db = getDb();
		const seed = await seedTestTeam('inh-' + Date.now(), db);
		const collection = await createCollection(db, {
			name: 'Inheritance Col',
			teamId: seed.team.id,
			createdById: seed.user.id,
		});
		const doc = await createDocument(db, {
			title: 'Inheritance Doc',
			teamId: seed.team.id,
			createdById: seed.user.id,
			collectionId: collection.id,
		});

		// Grantee has NO direct doc-ACL but a collection-ACL.
		const grantee = await seedTestTeam('inh-grantee-' + Date.now(), db);
		await setPermission(db, seed.team.id, {
			resourceType: 'collection',
			resourceId: collection.id,
			userId: grantee.user.id,
			permission: 'read_write',
		});

		const eff = await getEffectiveDocumentPermission(db, grantee.user.id, seed.team.id, doc.id);
		expect(eff).toBe('read_write');
	});

	// ── Bulk-Resolver (F-02-011 N+1 closure) ─────────────────────────────────

	describe('Bulk-Resolver', () => {
		it('getEffectiveCollectionPermissionsBulk returns empty Map for empty input', async () => {
			const db = getDb();
			const result = await getEffectiveCollectionPermissionsBulk(db, userA, teamA, []);
			expect(result.size).toBe(0);
		});

		it('getEffectiveCollectionPermissionsBulk single == single-API equivalence', async () => {
			const db = getDb();
			const seed = await seedTestTeam('bulk-eq-' + Date.now(), db);
			const col = await createCollection(db, {
				name: 'Eq Col',
				teamId: seed.team.id,
				createdById: seed.user.id,
			});
			const grantee = await seedTestTeam('bulk-eq-g-' + Date.now(), db);
			await setPermission(db, seed.team.id, {
				resourceType: 'collection',
				resourceId: col.id,
				userId: grantee.user.id,
				permission: 'admin',
			});

			const single = await getEffectiveCollectionPermission(
				db,
				grantee.user.id,
				seed.team.id,
				col.id
			);
			const bulk = await getEffectiveCollectionPermissionsBulk(
				db,
				grantee.user.id,
				seed.team.id,
				[col.id]
			);
			expect(bulk.get(col.id)).toBe(single);
			expect(single).toBe('admin');
		});

		it('getEffectiveCollectionPermissionsBulk picks highest of user + group grants', async () => {
			const db = getDb();
			const seed = await seedTestTeam('bulk-grp-' + Date.now(), db);
			const col = await createCollection(db, {
				name: 'GroupGrant Col',
				teamId: seed.team.id,
				createdById: seed.user.id,
			});
			const member = await seedTestTeam('bulk-grp-m-' + Date.now(), db);
			// The member must belong to the group's team for the membership to take
			// (F6 cross-tenant guard in addGroupMember).
			await db
				.update(users)
				.set({ teamId: seed.team.id })
				.where(eq(users.id, member.user.id));
			const group = await createGroup(db, seed.team.id, seed.user.id, {
				name: 'Reviewers-' + Date.now(),
			});
			await addGroupMember(db, group.id, member.user.id);

			await setPermission(db, seed.team.id, {
				resourceType: 'collection',
				resourceId: col.id,
				userId: member.user.id,
				permission: 'read_only',
			});
			await setPermission(db, seed.team.id, {
				resourceType: 'collection',
				resourceId: col.id,
				groupId: group.id,
				permission: 'admin',
			});

			const bulk = await getEffectiveCollectionPermissionsBulk(
				db,
				member.user.id,
				seed.team.id,
				[col.id]
			);
			expect(bulk.get(col.id)).toBe('admin');
		});

		it('getEffectiveDocumentPermissionsBulk falls back to collection ACL when doc has no direct grant', async () => {
			const db = getDb();
			const seed = await seedTestTeam('bulk-doc-inh-' + Date.now(), db);
			const col = await createCollection(db, {
				name: 'Inh Col',
				teamId: seed.team.id,
				createdById: seed.user.id,
			});
			const docWithDirect = await createDocument(db, {
				title: 'Direct',
				teamId: seed.team.id,
				createdById: seed.user.id,
				collectionId: col.id,
			});
			const docInherits = await createDocument(db, {
				title: 'Inherits',
				teamId: seed.team.id,
				createdById: seed.user.id,
				collectionId: col.id,
			});

			const grantee = await seedTestTeam('bulk-doc-inh-g-' + Date.now(), db);
			await setPermission(db, seed.team.id, {
				resourceType: 'collection',
				resourceId: col.id,
				userId: grantee.user.id,
				permission: 'read_only',
			});
			await setPermission(db, seed.team.id, {
				resourceType: 'document',
				resourceId: docWithDirect.id,
				userId: grantee.user.id,
				permission: 'admin',
			});

			const bulk = await getEffectiveDocumentPermissionsBulk(
				db,
				grantee.user.id,
				seed.team.id,
				[docWithDirect.id, docInherits.id]
			);
			expect(bulk.get(docWithDirect.id)).toBe('admin');
			expect(bulk.get(docInherits.id)).toBe('read_only');
		});

		it('getEffectiveDocumentPermissionsBulk returns null entries for docs without any ACL path', async () => {
			const db = getDb();
			const seed = await seedTestTeam('bulk-doc-null-' + Date.now(), db);
			const col = await createCollection(db, {
				name: 'NoGrant Col',
				teamId: seed.team.id,
				createdById: seed.user.id,
			});
			// "No ACL path" requires a RESTRICTED collection since OC-1: an open
			// one now yields the team default (covered below).
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, col.id));
			const doc = await createDocument(db, {
				title: 'NoGrant Doc',
				teamId: seed.team.id,
				createdById: seed.user.id,
				collectionId: col.id,
			});

			const stranger = await seedTestTeam('bulk-doc-null-s-' + Date.now(), db);

			const bulk = await getEffectiveDocumentPermissionsBulk(
				db,
				stranger.user.id,
				seed.team.id,
				[doc.id]
			);
			expect(bulk.get(doc.id)).toBeNull();
		});
	});

	// ── Team-Default (OC-1 / OC-5, design doc 2026-08-13) ────────────────────

	describe('open-collection team default', () => {
		it('member without grant gets read_write on a doc in an OPEN collection — single and bulk agree', async () => {
			const db = getDb();
			const seed = await seedTestTeam('td-open-' + Date.now(), db);
			const member = await seedTestTeam('td-open-m-' + Date.now(), db);
			const col = await createCollection(db, {
				name: 'Open Col',
				teamId: seed.team.id,
				createdById: seed.user.id,
			});
			const doc = await createDocument(db, {
				title: 'Open Doc',
				teamId: seed.team.id,
				createdById: seed.user.id,
				collectionId: col.id,
			});

			const single = await getEffectiveDocumentPermission(
				db,
				member.user.id,
				seed.team.id,
				doc.id
			);
			expect(single).toBe('read_write');

			const bulk = await getEffectiveDocumentPermissionsBulk(
				db,
				member.user.id,
				seed.team.id,
				[doc.id]
			);
			expect(bulk.get(doc.id)).toBe('read_write');

			const colSingle = await getEffectiveCollectionPermission(
				db,
				member.user.id,
				seed.team.id,
				col.id
			);
			expect(colSingle).toBe('read_write');
		});

		it('explicit read_only grant is NOT widened by the team default', async () => {
			const db = getDb();
			const seed = await seedTestTeam('td-explicit-' + Date.now(), db);
			const member = await seedTestTeam('td-explicit-m-' + Date.now(), db);
			const col = await createCollection(db, {
				name: 'Open Col Explicit',
				teamId: seed.team.id,
				createdById: seed.user.id,
			});
			await setPermission(db, seed.team.id, {
				resourceType: 'collection',
				resourceId: col.id,
				userId: member.user.id,
				permission: 'read_only',
			});
			// Explicit grants win over the default — an admin can deliberately
			// downgrade a member on an otherwise open collection.
			const perm = await getEffectiveCollectionPermission(
				db,
				member.user.id,
				seed.team.id,
				col.id
			);
			expect(perm).toBe('read_only');
		});

		it('doc without a collection gets the team default (§3.4a) — single and bulk agree', async () => {
			const db = getDb();
			const seed = await seedTestTeam('td-nullcol-' + Date.now(), db);
			const member = await seedTestTeam('td-nullcol-m-' + Date.now(), db);
			const doc = await createDocument(db, {
				title: 'Loose Doc',
				teamId: seed.team.id,
				createdById: seed.user.id,
				collectionId: null,
			});

			const single = await getEffectiveDocumentPermission(
				db,
				member.user.id,
				seed.team.id,
				doc.id
			);
			expect(single).toBe('read_write');

			const bulk = await getEffectiveDocumentPermissionsBulk(
				db,
				member.user.id,
				seed.team.id,
				[doc.id]
			);
			expect(bulk.get(doc.id)).toBe('read_write');
		});

		it('dangling/foreign collection reference fails CLOSED (OC-5) — single and bulk agree', async () => {
			const db = getDb();
			const seed = await seedTestTeam('td-dangle-' + Date.now(), db);
			const member = await seedTestTeam('td-dangle-m-' + Date.now(), db);
			const foreign = await seedTestTeam('td-dangle-f-' + Date.now(), db);
			// A collection in ANOTHER team — the FK accepts it, the resolver must not.
			const foreignCol = await createCollection(db, {
				name: 'Foreign Col',
				teamId: foreign.team.id,
				createdById: foreign.user.id,
			});
			const doc = await createDocument(db, {
				title: 'Dangling Doc',
				teamId: seed.team.id,
				createdById: seed.user.id,
				collectionId: null,
			});
			await db
				.update(documents)
				.set({ collectionId: foreignCol.id })
				.where(eq(documents.id, doc.id));

			const single = await getEffectiveDocumentPermission(
				db,
				member.user.id,
				seed.team.id,
				doc.id
			);
			expect(single).toBeNull();

			const bulk = await getEffectiveDocumentPermissionsBulk(
				db,
				member.user.id,
				seed.team.id,
				[doc.id]
			);
			expect(bulk.get(doc.id)).toBeNull();
		});

		it('foreign-team document resolves null even with the caller team id (no cross-team leak)', async () => {
			const db = getDb();
			const seed = await seedTestTeam('td-foreign-' + Date.now(), db);
			const foreign = await seedTestTeam('td-foreign-f-' + Date.now(), db);
			const foreignCol = await createCollection(db, {
				name: 'Foreign Open Col',
				teamId: foreign.team.id,
				createdById: foreign.user.id,
			});
			const foreignDoc = await createDocument(db, {
				title: 'Foreign Doc',
				teamId: foreign.team.id,
				createdById: foreign.user.id,
				collectionId: foreignCol.id,
			});

			const perm = await getEffectiveDocumentPermission(
				db,
				seed.user.id,
				seed.team.id,
				foreignDoc.id
			);
			expect(perm).toBeNull();
		});
	});
});
