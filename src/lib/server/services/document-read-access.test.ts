/**
 * H-1 / H-2 — restricted-collection read-access regression tests.
 *
 * Pins the confidentiality model for document reads:
 *   - documents in UNRESTRICTED collections are readable by the whole team
 *   - documents in RESTRICTED collections are readable only by the owner, a
 *     system admin, or a user with an effective (doc- or collection-level) ACL
 *
 * Covers both the single-document gate (`canReadDocument`, H-1) and the
 * list-filter predicate threaded through `listDocuments` / `countDocuments`
 * (`buildDocumentReadAccessPredicate`, H-2).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import {
	canReadDocument,
	canAccessCollection,
	listDocumentReaderIds,
	type ReadAccessContext,
} from './access-control';
import { makeTestActor } from '../../../tests/helpers/db';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { listDocuments, countDocuments } from './document-queries';
import { moveDocument } from './document-tree';
import { trackDocumentView, getRecentDocuments } from './views';
import { setPermission } from './permissions';
import { collections, collectionPermissions, users } from '#lib/server/db/schema/index.ts';

describe('Document read access — restricted collections (H-1/H-2)', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let adminId: string;
	/** A plain (non-admin) team member with no groups / no ACL grants. */
	let member: ReadAccessContext;
	let memberId: string;

	let openCollectionId: string; // unrestricted
	let restrictedCollectionId: string; // restricted

	let openDocId: string; // in open collection, created by admin
	let restrictedDocId: string; // in restricted collection, created by admin
	let restrictedDocDirectGrant: string; // restricted collection, doc-level grant to member
	let memberOwnedRestrictedDoc: string; // restricted collection, created by member

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('read-access-' + Date.now(), db);
		teamId = seed.team.id;
		adminId = seed.user.id;

		// A real non-admin member (seedTestTeam users are system admins).
		const m = takeFirst(
			await db
				.insert(users)
				.values({
					email: `member-${Date.now()}@example.com`,
					name: 'Plain Member',
					teamId,
					isSystemAdmin: false,
				})
				.returning(),
			'seed member'
		);
		memberId = m.id;
		member = { userId: memberId, teamId, isSystemAdmin: false };

		const open = await createCollection(db, {
			name: 'Open',
			teamId,
			createdById: adminId,
		});
		openCollectionId = open.id;

		const restricted = await createCollection(db, {
			name: 'Restricted',
			teamId,
			createdById: adminId,
		});
		restrictedCollectionId = restricted.id;
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedCollectionId));

		openDocId = (
			await createDocument(db, {
				title: 'Open doc',
				teamId,
				collectionId: openCollectionId,
				createdById: adminId,
			})
		).id;

		restrictedDocId = (
			await createDocument(db, {
				title: 'Secret doc',
				teamId,
				collectionId: restrictedCollectionId,
				createdById: adminId,
			})
		).id;

		restrictedDocDirectGrant = (
			await createDocument(db, {
				title: 'Secret doc with direct grant',
				teamId,
				collectionId: restrictedCollectionId,
				createdById: adminId,
			})
		).id;

		// OC-6 (A7): creating INTO a restricted collection now requires a write
		// grant on it. Grant temporarily, create the member-owned fixture, then
		// revoke — the tests below rely on the member having NO grant.
		await setPermission(db, teamId, {
			resourceType: 'collection',
			resourceId: restrictedCollectionId,
			userId: memberId,
			permission: 'read_write',
		});
		memberOwnedRestrictedDoc = (
			await createDocument(db, {
				title: 'Member-owned secret',
				teamId,
				collectionId: restrictedCollectionId,
				createdById: memberId,
			})
		).id;
		await db
			.delete(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, restrictedCollectionId),
					eq(collectionPermissions.userId, memberId)
				)
			);
	});

	describe('canReadDocument (single-document gate, H-1)', () => {
		it('allows reading a document in an unrestricted collection', async () => {
			const doc = { id: openDocId, collectionId: openCollectionId, createdById: adminId };
			expect(await canReadDocument(getDb(), member, doc)).toBe(true);
		});

		it('DENIES reading a restricted-collection document without an ACL grant', async () => {
			const doc = {
				id: restrictedDocId,
				collectionId: restrictedCollectionId,
				createdById: adminId,
			};
			expect(await canReadDocument(getDb(), member, doc)).toBe(false);
		});

		it('allows the document owner even inside a restricted collection', async () => {
			const doc = {
				id: memberOwnedRestrictedDoc,
				collectionId: restrictedCollectionId,
				createdById: memberId,
			};
			expect(await canReadDocument(getDb(), member, doc)).toBe(true);
		});

		it('allows a system admin to read any restricted document', async () => {
			const admin: ReadAccessContext = { userId: adminId, teamId, isSystemAdmin: true };
			const doc = {
				id: restrictedDocId,
				collectionId: restrictedCollectionId,
				createdById: adminId,
			};
			expect(await canReadDocument(getDb(), admin, doc)).toBe(true);
		});

		it('allows reading after a collection-level ACL grant', async () => {
			const db = getDb();
			await setPermission(db, teamId, {
				resourceType: 'collection',
				resourceId: restrictedCollectionId,
				userId: memberId,
				permission: 'read_only',
			});
			const doc = {
				id: restrictedDocId,
				collectionId: restrictedCollectionId,
				createdById: adminId,
			};
			expect(await canReadDocument(db, member, doc)).toBe(true);
		});

		it('allows reading via a document-level ACL grant (no collection grant)', async () => {
			const db = getDb();
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: restrictedDocDirectGrant,
				userId: memberId,
				permission: 'read_only',
			});
			const doc = {
				id: restrictedDocDirectGrant,
				collectionId: restrictedCollectionId,
				createdById: adminId,
			};
			expect(await canReadDocument(db, member, doc)).toBe(true);
		});
	});

	describe('listDocuments / countDocuments (list filter, H-2)', () => {
		it('hides restricted-collection documents from a member without access', async () => {
			// Fresh member (no grants) to isolate from the grants made above.
			const db = getDb();
			const m2 = takeFirst(
				await db
					.insert(users)
					.values({
						email: `member2-${Date.now()}@example.com`,
						name: 'Member Two',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'seed member2'
			);
			const access: ReadAccessContext = { userId: m2.id, teamId, isSystemAdmin: false };

			const visible = await listDocuments(db, teamId, { access });
			const ids = new Set(visible.map((d) => d.id));

			expect(ids.has(openDocId)).toBe(true); // unrestricted → visible
			expect(ids.has(restrictedDocId)).toBe(false); // restricted, no grant → hidden
			expect(ids.has(restrictedDocDirectGrant)).toBe(false);
			expect(ids.has(memberOwnedRestrictedDoc)).toBe(false); // owned by other member
		});

		it('filtering a restricted collection returns nothing for an excluded member', async () => {
			const db = getDb();
			const m3 = takeFirst(
				await db
					.insert(users)
					.values({
						email: `member3-${Date.now()}@example.com`,
						name: 'Member Three',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'seed member3'
			);
			const access: ReadAccessContext = { userId: m3.id, teamId, isSystemAdmin: false };

			const rows = await listDocuments(db, teamId, {
				collectionId: restrictedCollectionId,
				access,
			});
			expect(rows).toHaveLength(0);

			const total = await countDocuments(db, teamId, {
				collectionId: restrictedCollectionId,
				access,
			});
			expect(total).toBe(0);
		});

		it('includes a restricted document once the member is granted access', async () => {
			const db = getDb();
			const m4 = takeFirst(
				await db
					.insert(users)
					.values({
						email: `member4-${Date.now()}@example.com`,
						name: 'Member Four',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'seed member4'
			);
			const access: ReadAccessContext = { userId: m4.id, teamId, isSystemAdmin: false };

			await setPermission(db, teamId, {
				resourceType: 'collection',
				resourceId: restrictedCollectionId,
				userId: m4.id,
				permission: 'read_only',
			});

			const rows = await listDocuments(db, teamId, {
				collectionId: restrictedCollectionId,
				access,
			});
			expect(rows.length).toBeGreaterThan(0);
		});

		it('a system admin (no access filter) sees restricted documents', async () => {
			const db = getDb();
			const admin: ReadAccessContext = { userId: adminId, teamId, isSystemAdmin: true };
			const rows = await listDocuments(db, teamId, {
				collectionId: restrictedCollectionId,
				access: admin,
			});
			expect(rows.some((d) => d.id === restrictedDocId)).toBe(true);
		});
	});

	describe('canAccessCollection (L-4/L-5 gate)', () => {
		it('allows an unrestricted collection, denies a restricted one without access', async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `cac-${Date.now()}@example.com`,
						name: 'CAC Member',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'seed cac member'
			);
			const access: ReadAccessContext = { userId: m.id, teamId, isSystemAdmin: false };

			expect(await canAccessCollection(db, access, openCollectionId)).toBe(true);
			expect(await canAccessCollection(db, access, restrictedCollectionId)).toBe(false);

			await setPermission(db, teamId, {
				resourceType: 'collection',
				resourceId: restrictedCollectionId,
				userId: m.id,
				permission: 'read_only',
			});
			expect(await canAccessCollection(db, access, restrictedCollectionId)).toBe(true);
		});
	});

	describe('moveDocument destination gate (L-5)', () => {
		it('refuses moving a document into a restricted collection the actor cannot access', async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `mover-${Date.now()}@example.com`,
						name: 'Mover',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'seed mover'
			);
			const actor = makeTestActor({
				userId: m.id,
				teamId,
				capabilities: ['document.create'],
			});

			// A document the mover owns, currently in the open collection.
			const own = await createDocument(db, {
				title: 'Mover doc',
				teamId,
				collectionId: openCollectionId,
				createdById: m.id,
			});

			// Move into the restricted collection (mover has no access) → blocked.
			const blocked = await moveDocument(db, actor, own.id, {
				collectionId: restrictedCollectionId,
				parentDocumentId: null,
			});
			expect(blocked).toBeNull();

			// Move within the open collection's space (allowed).
			const ok = await moveDocument(db, actor, own.id, {
				collectionId: openCollectionId,
				parentDocumentId: null,
			});
			expect(ok).not.toBeNull();
		});
	});

	describe('listDocumentReaderIds (notification fan-out scoping, A3-H-15)', () => {
		// Self-contained data: other tests in this describe grant `member` access
		// to the shared restricted collection, so use a fresh member + collection.
		it('returns all team members for an unrestricted document', async () => {
			const ids = await listDocumentReaderIds(getDb(), teamId, {
				id: openDocId,
				collectionId: openCollectionId,
				createdById: adminId,
			});
			expect(ids).toContain(memberId);
			expect(ids).toContain(adminId);
		});

		it('excludes a member without access from a restricted document, keeps the owner', async () => {
			const db = getDb();
			const fresh = takeFirst(
				await db
					.insert(users)
					.values({
						email: `reader-fresh-${Date.now()}@example.com`,
						name: 'Fresh',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'fresh member'
			);
			const col = await createCollection(db, {
				name: 'Reader Restricted',
				teamId,
				createdById: adminId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, col.id));
			const secret = await createDocument(db, {
				title: 'Reader secret',
				teamId,
				collectionId: col.id,
				createdById: adminId,
			});

			const ids = await listDocumentReaderIds(db, teamId, {
				id: secret.id,
				collectionId: col.id,
				createdById: adminId,
			});
			expect(ids).not.toContain(fresh.id);
			expect(ids).toContain(adminId); // owner
		});

		it('honours excludeUserId (the actor never notifies themselves)', async () => {
			const ids = await listDocumentReaderIds(
				getDb(),
				teamId,
				{ id: openDocId, collectionId: openCollectionId, createdById: adminId },
				memberId
			);
			expect(ids).not.toContain(memberId);
		});
	});

	describe('getRecentDocuments view-history re-gate (A3-M-20)', () => {
		it('drops a now-restricted document from an excluded member recent list', async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `recent-${Date.now()}@example.com`,
						name: 'Recent Viewer',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'recent member'
			);
			const col = await createCollection(db, {
				name: 'Recent Col',
				teamId,
				createdById: adminId,
			});
			const doc = await createDocument(db, {
				title: 'Recently viewed',
				teamId,
				collectionId: col.id,
				createdById: adminId,
			});
			// The member views it while the collection is still unrestricted.
			await trackDocumentView(db, m.id, doc.id, teamId);

			const before = await getRecentDocuments(db, m.id, teamId, 10, {
				userId: m.id,
				teamId,
				isSystemAdmin: false,
			});
			expect(before.find((d) => d.id === doc.id)).toBeDefined();

			// The collection is later restricted; the member loses access.
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, col.id));

			const after = await getRecentDocuments(db, m.id, teamId, 10, {
				userId: m.id,
				teamId,
				isSystemAdmin: false,
			});
			expect(after.find((d) => d.id === doc.id)).toBeUndefined();
		});
	});
});
