import { describe, it, expect, beforeAll } from 'vitest';
import { saveDocumentContent } from './legacy-body-write';
import { eq, and, asc, isNull } from 'drizzle-orm';
import {
	createDocument,
	archiveDocument,
	unarchiveDocument,
	deleteDocument,
	restoreDocument,
	renameDocument,
	togglePublish,
	updateDocument,
} from './documents';
import { copyDocument } from './document-copy';
import {
	findDocument,
	listDocuments,
	listDocumentsPaginated,
	countDocuments,
	listDeletedDocuments,
	listArchivedDocuments,
	listSidebarDocuments,
	type DocumentListCursor,
} from './document-queries';
import {
	listActiveDescendantIds,
	reorderDocument,
	moveDocument,
	renumberSiblings,
} from './document-tree';
import { createCollection } from './collections';
import { setPermission } from './permissions';
import { documents, users, collections } from '#lib/server/db/schema/index.ts';
import { TEMPLATE_NOT_FOUND } from './templates';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import type { Capability } from '#lib/server/policies/capabilities.ts';

describe('Documents Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('doc-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;

		const col = await createCollection(db, {
			name: 'Test Collection',
			teamId,
			createdById: userId,
		});
		collectionId = col.id;
	});

	describe('createDocument', () => {
		it('creates a document as a draft (unpublished)', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
			});

			expect(doc.id).toBeTruthy();
			expect(doc.title).toBe('Untitled');
			expect(doc.publishedAt).toBeNull();
			expect(doc.deletedAt).toBeNull();
			expect(doc.teamId).toBe(teamId);
		});

		it('rejects unknown templateId', async () => {
			const db = getDb();
			await expect(
				createDocument(db, {
					teamId,
					createdById: userId,
					collectionId,
					templateId: '00000000-0000-4000-8000-000000000001',
				})
			).rejects.toThrow(TEMPLATE_NOT_FOUND);
		});

		it('creates a document with a custom title', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Mein Erstes Dokument',
				teamId,
				createdById: userId,
				collectionId,
			});

			expect(doc.title).toBe('Mein Erstes Dokument');
		});

		it('creates a child document with parentDocumentId', async () => {
			const db = getDb();

			const parent = await createDocument(db, {
				title: 'Elterndokument',
				teamId,
				createdById: userId,
				collectionId,
			});

			const child = await createDocument(db, {
				title: 'Kinddokument',
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: parent.id,
			});

			expect(child.parentDocumentId).toBe(parent.id);
		});

		it('automatically assigns an ascending sortOrder', async () => {
			const db = getDb();

			const doc1 = await createDocument(db, { teamId, createdById: userId, collectionId });
			const doc2 = await createDocument(db, { teamId, createdById: userId, collectionId });

			expect(doc2.sortOrder).toBeGreaterThan(doc1.sortOrder);
		});

		// OC-6 (A7): the target collection is a write-gated resource — previously
		// any collection UUID was accepted (restricted and cross-team included).
		it('rejects creating into a RESTRICTED collection the creator cannot write (OC-6)', async () => {
			const db = getDb();
			const restrictedCol = await createCollection(db, {
				name: `create-authz-${Date.now()}`,
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restrictedCol.id));
			const [member] = await db
				.insert(users)
				.values({
					email: `create-authz-${Date.now()}@example.com`,
					name: 'Create Stranger',
					teamId,
					role: 'member',
				})
				.returning();
			await expect(
				createDocument(db, {
					title: 'Should Fail',
					teamId,
					createdById: member!.id,
					collectionId: restrictedCol.id,
				})
			).rejects.toMatchObject({ name: 'AccessDeniedError', code: 'NO_PERMISSION' });
		});

		it('rejects creating into a foreign-team collection (OC-5 creation vector)', async () => {
			const db = getDb();
			const foreign = await seedTestTeam('create-foreign-' + Date.now(), db);
			const foreignCol = await createCollection(db, {
				name: 'Foreign Col',
				teamId: foreign.team.id,
				createdById: foreign.user.id,
			});
			await expect(
				createDocument(db, {
					title: 'Cross-Team',
					teamId,
					createdById: userId,
					collectionId: foreignCol.id,
				})
			).rejects.toMatchObject({ name: 'AccessDeniedError', code: 'NOT_FOUND' });
		});

		it('allows creating into an OPEN collection via the team default (OC-1)', async () => {
			const db = getDb();
			const [member] = await db
				.insert(users)
				.values({
					email: `create-open-${Date.now()}@example.com`,
					name: 'Create Member',
					teamId,
					role: 'member',
				})
				.returning();
			const doc = await createDocument(db, {
				title: 'Open Create',
				teamId,
				createdById: member!.id,
				collectionId,
			});
			expect(doc.collectionId).toBe(collectionId);
		});
	});

	describe('findDocument', () => {
		it('finds a document by ID', async () => {
			const db = getDb();

			const created = await createDocument(db, {
				title: 'Find Me',
				teamId,
				createdById: userId,
				collectionId,
			});

			const found = await findDocument(db, created.id, teamId);
			expect(found?.id).toBe(created.id);
			expect(found?.title).toBe('Find Me');
		});

		it('returns null when the ID does not exist', async () => {
			const db = getDb();
			const result = await findDocument(db, '00000000-0000-0000-0000-000000000000', teamId);
			expect(result).toBeNull();
		});

		it('returns null for a wrong teamId', async () => {
			const db = getDb();

			const created = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
			});

			const result = await findDocument(
				db,
				created.id,
				'00000000-0000-0000-0000-000000000000'
			);
			expect(result).toBeNull();
		});
	});

	describe('listDocuments', () => {
		it('lists active documents of a collection', async () => {
			const db = getDb();

			const before = await listDocuments(db, teamId, { collectionId });
			await createDocument(db, {
				title: 'List Me',
				teamId,
				createdById: userId,
				collectionId,
			});
			const after = await listDocuments(db, teamId, { collectionId });

			expect(after.length).toBe(before.length + 1);
		});

		it('excludes soft-deleted documents', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Wird gelöscht',
				teamId,
				createdById: userId,
				collectionId,
			});

			await deleteDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id
			);
			const docs = await listDocuments(db, teamId, { collectionId });
			const found = docs.find((d) => d.id === doc.id);

			expect(found).toBeUndefined();
		});

		it('filters by parentDocumentId = null (top level)', async () => {
			const db = getDb();

			const parent = await createDocument(db, {
				title: 'Elter',
				teamId,
				createdById: userId,
				collectionId,
			});

			await createDocument(db, {
				title: 'Kind',
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: parent.id,
			});

			const topLevel = await listDocuments(db, teamId, {
				collectionId,
				parentDocumentId: null,
			});

			const childInTopLevel = topLevel.find((d) => d.parentDocumentId !== null);
			expect(childInTopLevel).toBeUndefined();
		});
	});

	describe('countDocuments', () => {
		it('matches list length for the same filters (no pagination)', async () => {
			const db = getDb();
			await createDocument(db, {
				title: 'Count A',
				teamId,
				createdById: userId,
				collectionId,
			});
			await createDocument(db, {
				title: 'Count B',
				teamId,
				createdById: userId,
				collectionId,
			});
			const listed = await listDocuments(db, teamId, { collectionId });
			const total = await countDocuments(db, teamId, { collectionId });
			expect(total).toBe(listed.length);
		});

		it('counts only published when publishStatus is published', async () => {
			const db = getDb();
			const beforeTotal = await countDocuments(db, teamId, { collectionId });
			const beforePublished = await countDocuments(db, teamId, {
				collectionId,
				publishStatus: 'published',
			});
			const beforeDraft = await countDocuments(db, teamId, {
				collectionId,
				publishStatus: 'draft',
			});
			expect(beforePublished + beforeDraft).toBe(beforeTotal);

			await createDocument(db, {
				title: 'Only draft',
				teamId,
				createdById: userId,
				collectionId,
			});
			const pub = await createDocument(db, {
				title: 'Published one',
				teamId,
				createdById: userId,
				collectionId,
			});
			await togglePublish(db, makeTestActor({ userId, teamId, isSystemAdmin: true }), pub.id);

			expect(await countDocuments(db, teamId, { collectionId })).toBe(beforeTotal + 2);
			expect(
				await countDocuments(db, teamId, { collectionId, publishStatus: 'published' })
			).toBe(beforePublished + 1);
			expect(await countDocuments(db, teamId, { collectionId, publishStatus: 'draft' })).toBe(
				beforeDraft + 1
			);
		});
	});

	describe('listDocumentsPaginated (F-03-013)', () => {
		// Isolated collection so the pagination assertions are stable
		// regardless of how other tests pollute the suite-shared collection.
		let pagedCollectionId: string;
		const SEED_COUNT = 7;

		beforeAll(async () => {
			const db = getDb();
			const col = await createCollection(db, {
				name: 'Pagination Collection',
				teamId,
				createdById: userId,
			});
			pagedCollectionId = col.id;
			// Sequential creates → deterministic sortOrder (1, 2, ..., SEED_COUNT)
			// because createDocument auto-assigns next sortOrder per collection.
			for (let i = 0; i < SEED_COUNT; i++) {
				await createDocument(db, {
					title: `Paged ${i}`,
					teamId,
					createdById: userId,
					collectionId: pagedCollectionId,
				});
			}
		});

		it('returns limit + 1 rows so the route can detect "has more"', async () => {
			const db = getDb();
			const rows = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: 3,
			});
			// 7 seeded ≥ 4 (limit + 1) → the look-ahead row is included.
			expect(rows.length).toBe(4);
		});

		it('returns ≤ limit rows on the last page (no look-ahead row available)', async () => {
			const db = getDb();
			// limit > seed count → returns all SEED_COUNT rows, no +1.
			const rows = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: 100,
			});
			expect(rows.length).toBe(SEED_COUNT);
		});

		it('orders deterministically by (sortOrder, id) ascending', async () => {
			const db = getDb();
			const rows = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: 100,
			});
			// Verify each next row's (sortOrder, id) tuple is strictly
			// greater than the previous — i.e. stable, deterministic order
			// per the cursor's tie-break rule.
			for (let i = 1; i < rows.length; i++) {
				const a = rows[i - 1]!;
				const b = rows[i]!;
				if (a.sortOrder === b.sortOrder) {
					expect(b.id > a.id).toBe(true);
				} else {
					expect(b.sortOrder > a.sortOrder).toBe(true);
				}
			}
		});

		it('cursor resumes exactly after the last row of the prior page (no skip, no duplicate)', async () => {
			const db = getDb();
			// Page 1: limit=2 → fetch first 3, return first 2.
			const page1Rows = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: 2,
			});
			const page1Items = page1Rows.slice(0, 2);
			expect(page1Items).toHaveLength(2);
			const lastOfPage1 = page1Items[1]!;
			const cursor: DocumentListCursor = {
				s: lastOfPage1.sortOrder,
				i: lastOfPage1.id,
			};

			// Page 2: with cursor pointing at row 2 → next page starts at row 3.
			const page2Rows = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: 2,
				cursor,
			});
			const page2Items = page2Rows.slice(0, 2);
			expect(page2Items).toHaveLength(2);

			// No overlap with page 1, no skip:
			const page1Ids = page1Items.map((r) => r.id);
			const page2Ids = page2Items.map((r) => r.id);
			expect(page1Ids).not.toContain(page2Items[0]!.id);
			expect(page1Ids).not.toContain(page2Items[1]!.id);

			// And page 2 row 1 is the immediate successor of page 1 row 2
			// in the deterministic sort — i.e. the row at position [2] of
			// the full ordered list.
			const fullList = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: SEED_COUNT,
			});
			const fullIds = fullList.slice(0, SEED_COUNT).map((r) => r.id);
			expect(page2Ids[0]).toBe(fullIds[2]);
			expect(page2Ids[1]).toBe(fullIds[3]);
		});

		it('walking all pages reconstructs the full ordered list with no gaps or duplicates', async () => {
			const db = getDb();
			const PAGE = 2;
			const collected: string[] = [];
			let cursor: DocumentListCursor | undefined;
			// Hard cap on iterations: SEED_COUNT pages worst-case (limit=1).
			for (let safety = 0; safety < SEED_COUNT + 5; safety++) {
				const rows = await listDocumentsPaginated(db, teamId, {
					collectionId: pagedCollectionId,
					limit: PAGE,
					cursor,
				});
				const hasMore = rows.length > PAGE;
				const items = hasMore ? rows.slice(0, PAGE) : rows;
				for (const r of items) collected.push(r.id);
				if (!hasMore) break;
				const last = items[items.length - 1]!;
				cursor = {
					s: last.sortOrder,
					i: last.id,
				};
			}
			// Reference: the same query without pagination must equal the
			// concatenation of all pages (in order, no dupes, no gaps).
			const reference = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: SEED_COUNT,
			});
			const referenceIds = reference.slice(0, SEED_COUNT).map((r) => r.id);
			expect(collected).toEqual(referenceIds);
			expect(new Set(collected).size).toBe(collected.length); // no dupes
			expect(collected.length).toBe(SEED_COUNT);
		});

		it('respects team scope — cross-team caller gets empty page even with crafted cursor', async () => {
			const db = getDb();
			const otherTeam = await seedTestTeam('cursor-other-' + Date.now(), db);
			// Craft a cursor that, on the seeded team, would land mid-list.
			const seedRows = await listDocumentsPaginated(db, teamId, {
				collectionId: pagedCollectionId,
				limit: SEED_COUNT,
			});
			const mid = seedRows[2]!;
			const craftedCursor: DocumentListCursor = {
				s: mid.sortOrder,
				i: mid.id,
			};
			// Other team uses the same cursor — must NOT leak our team's rows.
			const rows = await listDocumentsPaginated(db, otherTeam.team.id, {
				collectionId: pagedCollectionId,
				limit: SEED_COUNT,
				cursor: craftedCursor,
			});
			expect(rows).toEqual([]);
		});
	});

	describe('deleteDocument and restoreDocument', () => {
		it('soft-deletes a document', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Zum Löschen',
				teamId,
				createdById: userId,
				collectionId,
			});

			const deleted = await deleteDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id
			);
			expect(deleted?.id).toBe(doc.id);

			const found = await findDocument(db, doc.id, teamId);
			expect(found?.deletedAt).not.toBeNull();
		});

		it('appears in listDeletedDocuments after delete', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Im Papierkorb',
				teamId,
				createdById: userId,
				collectionId,
			});

			await deleteDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id
			);
			const trash = await listDeletedDocuments(db, { userId, teamId, isSystemAdmin: true });
			const found = trash.find((d) => d.id === doc.id);

			expect(found).toBeDefined();
			expect(found?.deletedAt).not.toBeNull();
		});

		it('restores a document', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Restore Me',
				teamId,
				createdById: userId,
				collectionId,
			});

			await deleteDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id
			);
			const restored = await restoreDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id
			);

			expect(restored?.id).toBe(doc.id);
			expect(restored?.deletedAt).toBeNull();
		});

		it('returns null when a non-deleted document is restored', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Nicht gelöscht',
				teamId,
				createdById: userId,
				collectionId,
			});

			const result = await restoreDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id
			);
			expect(result).toBeNull();
		});

		/*
		 * Cascade-delete regression suite.
		 *
		 * Until this fix, deleting a parent document left its children with a
		 * stale `parentDocumentId` pointing into the trash. Children survived
		 * the delete and still showed up in NestedDocuments queries against
		 * the (now-trashed) parent — the user reported that as orphaned ghost
		 * documents. The cascade now soft-deletes the entire active subtree
		 * in one transaction.
		 */
		describe('cascade soft-delete', () => {
			it('soft-deletes all active descendants when a parent is trashed', async () => {
				const db = getDb();
				const root = await createDocument(db, {
					title: 'Cascade root',
					teamId,
					createdById: userId,
					collectionId,
				});
				const child1 = await createDocument(db, {
					title: 'Cascade child 1',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: root.id,
				});
				const child2 = await createDocument(db, {
					title: 'Cascade child 2',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: root.id,
				});
				const grandchild = await createDocument(db, {
					title: 'Cascade grandchild',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: child1.id,
				});

				const result = await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					root.id
				);

				expect(result?.descendantCount).toBe(3);

				expect((await findDocument(db, root.id, teamId))?.deletedAt).not.toBeNull();
				expect((await findDocument(db, child1.id, teamId))?.deletedAt).not.toBeNull();
				expect((await findDocument(db, child2.id, teamId))?.deletedAt).not.toBeNull();
				expect((await findDocument(db, grandchild.id, teamId))?.deletedAt).not.toBeNull();
			});

			it('returns descendantCount: 0 for a leaf document', async () => {
				const db = getDb();
				const leaf = await createDocument(db, {
					title: 'Leaf',
					teamId,
					createdById: userId,
					collectionId,
				});

				const result = await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					leaf.id
				);

				expect(result?.id).toBe(leaf.id);
				expect(result?.descendantCount).toBe(0);
			});

			it('does not re-trash an already-deleted child (preserves its original deletedAt)', async () => {
				const db = getDb();
				const root = await createDocument(db, {
					title: 'Root with pre-trashed child',
					teamId,
					createdById: userId,
					collectionId,
				});
				const child = await createDocument(db, {
					title: 'Pre-trashed child',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: root.id,
				});

				// Pre-trash the child first; capture its timestamp.
				await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					child.id
				);
				const preTrashed = await findDocument(db, child.id, teamId);
				const childOriginalDeletedAt = preTrashed?.deletedAt;
				expect(childOriginalDeletedAt).not.toBeNull();

				// Wait long enough that re-trash would visibly bump the timestamp
				// (drizzle uses Date.now()-ish precision; 50ms is plenty).
				await new Promise((r) => setTimeout(r, 50));

				const result = await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					root.id
				);

				// The cascade should report 0 — the child was already in the trash.
				expect(result?.descendantCount).toBe(0);

				const childAfter = await findDocument(db, child.id, teamId);
				expect(childAfter?.deletedAt?.getTime()).toBe(
					childOriginalDeletedAt instanceof Date
						? childOriginalDeletedAt.getTime()
						: childOriginalDeletedAt
				);
			});

			it('returns null when the document is already in the trash', async () => {
				const db = getDb();
				const doc = await createDocument(db, {
					title: 'Already trashed',
					teamId,
					createdById: userId,
					collectionId,
				});
				await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					doc.id
				);

				const result = await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					doc.id
				);

				expect(result).toBeNull();
			});

			it('respects tenant boundaries — cannot trash documents from other teams', async () => {
				const db = getDb();
				const otherSeed = await seedTestTeam('cascade-tenant-' + Date.now(), db);
				const otherCol = await createCollection(db, {
					name: 'Other Col',
					teamId: otherSeed.team.id,
					createdById: otherSeed.user.id,
				});
				const otherDoc = await createDocument(db, {
					title: 'Other team doc',
					teamId: otherSeed.team.id,
					createdById: otherSeed.user.id,
					collectionId: otherCol.id,
				});

				// Try to delete it as our team — should silently noop (returns null)
				const result = await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					otherDoc.id
				);
				expect(result).toBeNull();

				const stillThere = await findDocument(db, otherDoc.id, otherSeed.team.id);
				expect(stillThere?.deletedAt).toBeNull();
			});
		});

		describe('listActiveDescendantIds', () => {
			it('returns empty array for a leaf document', async () => {
				const db = getDb();
				const leaf = await createDocument(db, {
					title: 'Solo',
					teamId,
					createdById: userId,
					collectionId,
				});

				expect(await listActiveDescendantIds(db, leaf.id, teamId)).toEqual([]);
			});

			it('walks transitive descendants and excludes the root itself', async () => {
				const db = getDb();
				const root = await createDocument(db, {
					title: 'Tree root',
					teamId,
					createdById: userId,
					collectionId,
				});
				const a = await createDocument(db, {
					title: 'A',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: root.id,
				});
				const aa = await createDocument(db, {
					title: 'A.A',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: a.id,
				});

				const ids = await listActiveDescendantIds(db, root.id, teamId);

				expect(ids).toEqual(expect.arrayContaining([a.id, aa.id]));
				expect(ids).not.toContain(root.id);
				expect(ids).toHaveLength(2);
			});

			it('skips already-trashed descendants', async () => {
				const db = getDb();
				const root = await createDocument(db, {
					title: 'Root with mixed children',
					teamId,
					createdById: userId,
					collectionId,
				});
				const live = await createDocument(db, {
					title: 'Live',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: root.id,
				});
				const dead = await createDocument(db, {
					title: 'Dead',
					teamId,
					createdById: userId,
					collectionId,
					parentDocumentId: root.id,
				});
				await deleteDocument(
					db,
					makeTestActor({ userId, teamId, isSystemAdmin: true }),
					dead.id
				);

				const ids = await listActiveDescendantIds(db, root.id, teamId);

				expect(ids).toEqual([live.id]);
			});
		});
	});

	describe('archiveDocument, listArchivedDocuments, unarchiveDocument', () => {
		it('archives, lists and restores', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				title: 'Archiv Test',
				teamId,
				createdById: userId,
				collectionId,
			});

			const ownerActor = makeTestActor({ userId, teamId, isSystemAdmin: true });
			const archived = await archiveDocument(db, ownerActor, doc.id);
			expect(archived?.id).toBe(doc.id);

			const listed = await listArchivedDocuments(db, { userId, teamId, isSystemAdmin: true });
			const row = listed.find((d) => d.id === doc.id);
			expect(row).toBeDefined();
			expect(row?.archivedAt).not.toBeNull();
			expect(row?.collectionName).toBe('Test Collection');

			const unarchived = await unarchiveDocument(db, ownerActor, doc.id);
			expect(unarchived?.id).toBe(doc.id);

			const after = await listArchivedDocuments(db, { userId, teamId, isSystemAdmin: true });
			expect(after.find((d) => d.id === doc.id)).toBeUndefined();
		});
	});

	describe('renameDocument (Strang 1 Phase 2 — assertResourceAccess)', () => {
		// Owner is the team-creating user (`userId`). We add a second member user
		// in the same team for ACL-based pass/fail cases, plus a foreign team.
		let memberId: string;
		let foreignTeamId: string;
		let foreignUserId: string;

		beforeAll(async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `doc-rename-member-${Date.now()}@example.com`,
						name: 'Rename Member',
						teamId,
						role: 'member',
					})
					.returning(),
				'documents:renameMember'
			);
			memberId = m.id;

			const foreign = await seedTestTeam('doc-rename-foreign-' + Date.now(), db);
			foreignTeamId = foreign.team.id;
			foreignUserId = foreign.user.id;
		});

		// Capability `document.create` is the proxy capability used by `renameDocument`
		// (see service docstring). All "may write" tests need it; the
		// no-capability test deliberately omits it to exercise NO_CAPABILITY.
		const writeCaps: Capability[] = ['document.create'];

		it('owner can rename when capability is present (owner bypass after cap-check)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Owner Title',
				teamId,
				createdById: userId,
				collectionId,
			});
			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeCaps });
			const renamed = await renameDocument(db, ownerActor, doc.id, 'Owner Renamed');
			expect(renamed?.title).toBe('Owner Renamed');
		});

		it('member with read_write permission can rename', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member RW',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			const renamed = await renameDocument(db, memberActor, doc.id, 'Member Renamed');
			expect(renamed?.title).toBe('Member Renamed');
		});

		it('member with read_only permission is rejected (NO_PERMISSION → 403)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member RO',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_only',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(
				renameDocument(db, memberActor, doc.id, 'Should Fail')
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_PERMISSION',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.title).toBe('Member RO');
		});

		it('member without grant on a RESTRICTED collection is rejected (NO_PERMISSION)', async () => {
			const db = getDb();
			// OC-1: an open collection now resolves the team default, so the
			// deny-pin needs the real product model — a restricted collection.
			const restrictedCol = await createCollection(db, {
				name: 'Rename Restricted',
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restrictedCol.id));
			const doc = await createDocument(db, {
				title: 'No ACL',
				teamId,
				createdById: userId,
				collectionId: restrictedCol.id,
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(
				renameDocument(db, memberActor, doc.id, 'Should Fail')
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_PERMISSION',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.title).toBe('No ACL');
		});

		it('member without document.create capability is rejected (NO_CAPABILITY → 403)', async () => {
			// ADR 0003 § 7: Capability gate runs BEFORE the resource lookup, so even
			// an actor with `read_write` ACL on the doc fails when the global cap
			// is missing. This mirrors the route-level fast-fail behaviour and
			// guarantees that demoting a user (e.g. Editor → Viewer) immediately
			// revokes their write across the entire surface.
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'No Cap',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const noCapActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: [], // explicitly empty — no document.create
			});
			await expect(
				renameDocument(db, noCapActor, doc.id, 'Should Fail')
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.create',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.title).toBe('No Cap');
		});

		it('cross-team caller is rejected (NOT_FOUND → 404, no enumeration)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Local Doc',
				teamId,
				createdById: userId,
				collectionId,
			});
			const foreignActor = makeTestActor({
				userId: foreignUserId,
				teamId: foreignTeamId,
				capabilities: writeCaps,
			});
			await expect(
				renameDocument(db, foreignActor, doc.id, 'Hijacked')
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.title).toBe('Local Doc');
		});
	});

	// ── Strang 1 Phase 2 Welle 1 — destructive `_any`-cap gate ────────────────
	// archiveDocument / unarchiveDocument require BOTH `document.create` (write)
	// AND `document.archive_any` for non-owners. Owners may always archive their
	// own docs. togglePublish + updateDocument are regular writes (no `_any`).
	describe('archive/unarchive destructive cap-gate (Welle 1)', () => {
		let memberId: string;
		const writeCaps: Capability[] = ['document.create'];
		const writeAndArchive: Capability[] = ['document.create', 'document.archive_any'];

		beforeAll(async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `doc-arch-member-${Date.now()}@example.com`,
						name: 'Arch Member',
						teamId,
						role: 'member',
					})
					.returning(),
				'documents:archMember'
			);
			memberId = m.id;
		});

		it('owner can archive without document.archive_any (owner bypass)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Owner Arch',
				teamId,
				createdById: userId,
				collectionId,
			});
			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeCaps });
			const archived = await archiveDocument(db, ownerActor, doc.id);
			expect(archived?.id).toBe(doc.id);
		});

		it('member with read_write + archive_any cap can archive', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member Arch OK',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeAndArchive,
			});
			const archived = await archiveDocument(db, memberActor, doc.id);
			expect(archived?.id).toBe(doc.id);
		});

		it('member with read_write but WITHOUT archive_any → NO_CAPABILITY (the new gate)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member Arch Block',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps, // no archive_any
			});
			await expect(archiveDocument(db, memberActor, doc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.archive_any',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.archivedAt).toBeNull();
		});

		it('unarchive applies the same cap gate (member without archive_any blocked)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member Unarch Block',
				teamId,
				createdById: userId,
				collectionId,
			});
			// First archive as the owner.
			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeAndArchive });
			await archiveDocument(db, ownerActor, doc.id);

			// Now a member tries to unarchive without the cap.
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(unarchiveDocument(db, memberActor, doc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
			});
		});
	});

	describe('togglePublish + updateDocument cap-gate (Welle 1)', () => {
		let memberId: string;
		const writeCaps: Capability[] = ['document.create'];

		beforeAll(async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `doc-pub-member-${Date.now()}@example.com`,
						name: 'Pub Member',
						teamId,
						role: 'member',
					})
					.returning(),
				'documents:pubMember'
			);
			memberId = m.id;
		});

		it('togglePublish: member without document.create cap → NO_CAPABILITY', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Pub Block',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const noCapActor = makeTestActor({ userId: memberId, teamId, capabilities: [] });
			await expect(togglePublish(db, noCapActor, doc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.create',
			});
		});

		it('updateDocument: member with read_only is rejected (NO_PERMISSION)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Settings RO',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_only',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(
				updateDocument(db, memberActor, doc.id, { fullWidth: true })
			).rejects.toMatchObject({ name: 'AccessDeniedError', code: 'NO_PERMISSION' });
		});

		it('updateDocument: owner can change settings without explicit ACL', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Settings Owner',
				teamId,
				createdById: userId,
				collectionId,
			});
			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeCaps });
			const updated = await updateDocument(db, ownerActor, doc.id, { fullWidth: true });
			expect(updated?.fullWidth).toBe(true);
		});
	});

	// ── Strang 1 Phase 2 Welle 2 — destructive `delete_any` cap-gate ─────────
	// deleteDocument / restoreDocument require document.create (write) AND
	// document.delete_any for non-owners. Owners may always delete or restore
	// their own docs. Closes F-03-002 / F-03-024.
	describe('delete/restore destructive cap-gate (Welle 2)', () => {
		let memberId: string;
		const writeCaps: Capability[] = ['document.create'];
		const writeAndDelete: Capability[] = ['document.create', 'document.delete_any'];

		beforeAll(async () => {
			const db = getDb();
			const m = takeFirst(
				await db
					.insert(users)
					.values({
						email: `doc-del-member-${Date.now()}@example.com`,
						name: 'Del Member',
						teamId,
						role: 'member',
					})
					.returning(),
				'documents:delMember'
			);
			memberId = m.id;
		});

		it('owner can delete without delete_any (owner bypass)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Owner Del',
				teamId,
				createdById: userId,
				collectionId,
			});
			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeCaps });
			const deleted = await deleteDocument(db, ownerActor, doc.id);
			expect(deleted?.id).toBe(doc.id);
		});

		it('member with read_write but WITHOUT delete_any → NO_CAPABILITY', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member Del Block',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(deleteDocument(db, memberActor, doc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.delete_any',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.deletedAt).toBeNull();
		});

		it('member with read_write + delete_any cap can delete', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Member Del OK',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});
			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeAndDelete,
			});
			const deleted = await deleteDocument(db, memberActor, doc.id);
			expect(deleted?.id).toBe(doc.id);
		});

		it('restoreDocument applies the same cap gate (member without delete_any blocked)', async () => {
			// Setup order matches reality: owner shares the doc with a member,
			// then trashes it. The member then tries to restore. F-02-009 hardened
			// `setPermission` to refuse writes against trashed docs (defensive
			// no-op), so the share MUST happen before the trash.
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Restore Block',
				teamId,
				createdById: userId,
				collectionId,
			});
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: doc.id,
				userId: memberId,
				permission: 'read_write',
			});

			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeAndDelete });
			await deleteDocument(db, ownerActor, doc.id);

			const memberActor = makeTestActor({
				userId: memberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(restoreDocument(db, memberActor, doc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.delete_any',
			});
		});

		it('restoreDocument: owner can restore own trashed doc without delete_any', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Owner Restore',
				teamId,
				createdById: userId,
				collectionId,
			});
			const ownerActor = makeTestActor({ userId, teamId, capabilities: writeCaps });
			await deleteDocument(db, ownerActor, doc.id);
			const restored = await restoreDocument(db, ownerActor, doc.id);
			expect(restored?.id).toBe(doc.id);
			expect(restored?.deletedAt).toBeNull();
		});

		it('cross-team caller cannot delete (NOT_FOUND → 404, no enumeration)', async () => {
			const db = getDb();
			const doc = await createDocument(db, {
				title: 'Local Del',
				teamId,
				createdById: userId,
				collectionId,
			});
			const foreignActor = makeTestActor({
				userId: memberId,
				teamId: '00000000-0000-0000-0000-000000000099', // non-existent team
				capabilities: writeAndDelete,
			});
			await expect(deleteDocument(db, foreignActor, doc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});

			const fresh = await findDocument(db, doc.id, teamId);
			expect(fresh?.deletedAt).toBeNull();
		});
	});

	describe('saveDocumentContent', () => {
		it('saves TipTap JSON and plaintext', async () => {
			const db = getDb();

			const doc = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
			});

			const content = {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello World' }] }],
			};

			const saved = await saveDocumentContent(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id,
				content,
				'Hello World'
			);
			expect(saved?.id).toBe(doc.id);

			const loaded = await findDocument(db, doc.id, teamId);
			expect(loaded?.text).toBe('Hello World');
			expect(loaded?.content).toMatchObject(content);
		});

		it('reports contentChanged for the reader fan-out gate (N-3)', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
			const doc = await createDocument(db, { teamId, createdById: userId, collectionId });
			const content = {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v1' }] }],
			};

			// First write of this content → changed (was empty/different).
			const first = await saveDocumentContent(db, actor, doc.id, content, 'v1');
			expect(first?.contentChanged).toBe(true);

			// Re-saving the identical content → no-op, must NOT trigger a fan-out.
			const again = await saveDocumentContent(db, actor, doc.id, content, 'v1');
			expect(again?.contentChanged).toBe(false);

			// A real edit → changed again.
			const edited = {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'v2' }] }],
			};
			const third = await saveDocumentContent(db, actor, doc.id, edited, 'v2');
			expect(third?.contentChanged).toBe(true);
		});
	});

	/*
	 * reorderDocument has *six* meaningful execution paths (before/after × same-
	 * parent / cross-parent / cross-collection, plus `into` and cycle guards).
	 * Each test isolates a path against an isolated Collection/Parent so we
	 * never depend on test ordering or sortOrder leakage from earlier specs.
	 *
	 * Helper conventions:
	 *   - `mkRoot()` creates a fresh top-level doc inside a fresh collection
	 *     so its parent/collection space starts empty.
	 *   - `siblingsOf(parentId)` returns the doc IDs in current sortOrder for
	 *     a given parent — the canonical "what does the user actually see in
	 *     the sidebar tree?" check.
	 */
	describe('reorderDocument', () => {
		// These cases exercise the ordering ALGORITHM; authz is covered separately
		// below. A system-admin actor bypasses the per-resource ACL (D-1) so the
		// algorithm assertions stay focused. Built in beforeAll — teamId/userId are
		// only assigned by the outer beforeAll, not at describe-collection time.
		let actor: ReturnType<typeof makeTestActor>;
		beforeAll(() => {
			actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		});

		async function mkCollection(label: string) {
			const db = getDb();
			const col = await createCollection(db, {
				name: `${label} ${Date.now()}-${Math.random()}`,
				teamId,
				createdById: userId,
			});
			return col.id;
		}

		async function mkDoc(opts: { collectionId: string; parentDocumentId?: string | null }) {
			const db = getDb();
			return createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: opts.collectionId,
				parentDocumentId: opts.parentDocumentId ?? null,
			});
		}

		async function siblingsOf(
			parentId: string | null,
			opts: { collectionId?: string | null } = {}
		): Promise<string[]> {
			const db = getDb();
			const where = and(
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				parentId
					? eq(documents.parentDocumentId, parentId)
					: isNull(documents.parentDocumentId),
				opts.collectionId
					? eq(documents.collectionId, opts.collectionId)
					: opts.collectionId === null
						? isNull(documents.collectionId)
						: undefined
			);
			const rows = await db
				.select({ id: documents.id, sortOrder: documents.sortOrder })
				.from(documents)
				.where(where)
				.orderBy(asc(documents.sortOrder), asc(documents.createdAt));
			return rows.map((r) => r.id);
		}

		describe('same-parent reorder', () => {
			it('moves doc before its right neighbour', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-same-before');
				const a = await mkDoc({ collectionId: col });
				const b = await mkDoc({ collectionId: col });
				const c = await mkDoc({ collectionId: col });

				const result = await reorderDocument(db, actor, c.id, a.id, 'before');

				expect(result).not.toBeNull();
				expect(await siblingsOf(null, { collectionId: col })).toEqual([c.id, a.id, b.id]);
			});

			it('moves doc after its left neighbour', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-same-after');
				const a = await mkDoc({ collectionId: col });
				const b = await mkDoc({ collectionId: col });
				const c = await mkDoc({ collectionId: col });

				const result = await reorderDocument(db, actor, a.id, b.id, 'after');

				expect(result).not.toBeNull();
				expect(await siblingsOf(null, { collectionId: col })).toEqual([b.id, a.id, c.id]);
			});

			it('placing before the first sibling lands at index 0', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-first');
				const a = await mkDoc({ collectionId: col });
				const b = await mkDoc({ collectionId: col });

				await reorderDocument(db, actor, b.id, a.id, 'before');

				expect(await siblingsOf(null, { collectionId: col })).toEqual([b.id, a.id]);
			});

			it('placing after the last sibling lands at the end', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-last');
				const a = await mkDoc({ collectionId: col });
				const b = await mkDoc({ collectionId: col });

				await reorderDocument(db, actor, a.id, b.id, 'after');

				expect(await siblingsOf(null, { collectionId: col })).toEqual([b.id, a.id]);
			});
		});

		describe('cross-parent before/after (regression for the silent 404 bug)', () => {
			/*
			 * Until this fix, the siblings query used the *source* parent — so
			 * dropping a top-level doc onto a child of someone else returned
			 * "target is not a sibling" → null → 404. The whole "drag into any
			 * hierarchy" UX was broken. These specs lock in the new behaviour.
			 */
			it('moves doc into a different parent via "before"', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-cross-before');
				const otherParent = await mkDoc({ collectionId: col });
				const targetChild = await mkDoc({
					collectionId: col,
					parentDocumentId: otherParent.id,
				});
				const orphan = await mkDoc({ collectionId: col });

				const result = await reorderDocument(
					db,
					actor,
					orphan.id,
					targetChild.id,
					'before'
				);

				expect(result).not.toBeNull();

				const moved = await findDocument(db, orphan.id, teamId);
				expect(moved?.parentDocumentId).toBe(otherParent.id);

				expect(await siblingsOf(otherParent.id)).toEqual([orphan.id, targetChild.id]);
				// The original top-level list no longer contains the orphan.
				expect(await siblingsOf(null, { collectionId: col })).toEqual([otherParent.id]);
			});

			it('moves doc into a different parent via "after"', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-cross-after');
				const otherParent = await mkDoc({ collectionId: col });
				const targetChild = await mkDoc({
					collectionId: col,
					parentDocumentId: otherParent.id,
				});
				const orphan = await mkDoc({ collectionId: col });

				await reorderDocument(db, actor, orphan.id, targetChild.id, 'after');

				const moved = await findDocument(db, orphan.id, teamId);
				expect(moved?.parentDocumentId).toBe(otherParent.id);
				expect(await siblingsOf(otherParent.id)).toEqual([targetChild.id, orphan.id]);
			});

			it('moves doc to root level when target is at root', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-up-to-root');
				const parent = await mkDoc({ collectionId: col });
				const rootDoc = await mkDoc({ collectionId: col });
				const child = await mkDoc({ collectionId: col, parentDocumentId: parent.id });

				await reorderDocument(db, actor, child.id, rootDoc.id, 'after');

				const moved = await findDocument(db, child.id, teamId);
				expect(moved?.parentDocumentId).toBeNull();
				expect(await siblingsOf(null, { collectionId: col })).toEqual([
					parent.id,
					rootDoc.id,
					child.id,
				]);
			});
		});

		describe('cross-collection move', () => {
			it('changes collectionId to match the target', async () => {
				const db = getDb();
				const colA = await mkCollection('reorder-col-a');
				const colB = await mkCollection('reorder-col-b');
				const docInA = await mkDoc({ collectionId: colA });
				const targetInB = await mkDoc({ collectionId: colB });

				await reorderDocument(db, actor, docInA.id, targetInB.id, 'after');

				const moved = await findDocument(db, docInA.id, teamId);
				expect(moved?.collectionId).toBe(colB);
				expect(await siblingsOf(null, { collectionId: colA })).toEqual([]);
				expect(await siblingsOf(null, { collectionId: colB })).toEqual([
					targetInB.id,
					docInA.id,
				]);
			});
		});

		describe('"into" — make doc a child of target', () => {
			it('appends as last child of an empty parent', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-into-empty');
				const parent = await mkDoc({ collectionId: col });
				const orphan = await mkDoc({ collectionId: col });

				const result = await reorderDocument(db, actor, orphan.id, parent.id, 'into');

				expect(result).not.toBeNull();
				expect(await siblingsOf(parent.id)).toEqual([orphan.id]);

				const moved = await findDocument(db, orphan.id, teamId);
				expect(moved?.parentDocumentId).toBe(parent.id);
				expect(moved?.collectionId).toBe(col);
			});

			it('appends after the existing last child', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-into-append');
				const parent = await mkDoc({ collectionId: col });
				const existing = await mkDoc({ collectionId: col, parentDocumentId: parent.id });
				const orphan = await mkDoc({ collectionId: col });

				await reorderDocument(db, actor, orphan.id, parent.id, 'into');

				expect(await siblingsOf(parent.id)).toEqual([existing.id, orphan.id]);
			});

			it('moves cross-collection along with the parent change', async () => {
				const db = getDb();
				const colA = await mkCollection('reorder-into-cross-a');
				const colB = await mkCollection('reorder-into-cross-b');
				const parent = await mkDoc({ collectionId: colA });
				const orphan = await mkDoc({ collectionId: colB });

				await reorderDocument(db, actor, orphan.id, parent.id, 'into');

				const moved = await findDocument(db, orphan.id, teamId);
				expect(moved?.parentDocumentId).toBe(parent.id);
				expect(moved?.collectionId).toBe(colA);
			});

			it('drags the whole subtree across collections (regression)', async () => {
				const db = getDb();
				const colA = await mkCollection('reorder-into-subtree-a');
				const colB = await mkCollection('reorder-into-subtree-b');
				const parent = await mkDoc({ collectionId: colA });
				const movedRoot = await mkDoc({ collectionId: colB });
				const child = await mkDoc({ collectionId: colB, parentDocumentId: movedRoot.id });

				await reorderDocument(db, actor, movedRoot.id, parent.id, 'into');

				// The dragged root reparents into colA, and its child follows.
				expect((await findDocument(db, movedRoot.id, teamId))?.collectionId).toBe(colA);
				expect((await findDocument(db, child.id, teamId))?.collectionId).toBe(colA);
				// Child keeps its parent — only the collection changed.
				expect((await findDocument(db, child.id, teamId))?.parentDocumentId).toBe(
					movedRoot.id
				);
			});
		});

		describe('cycle prevention', () => {
			it('rejects "into" when target is already a descendant', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-cycle-into');
				const grandparent = await mkDoc({ collectionId: col });
				const parent = await mkDoc({
					collectionId: col,
					parentDocumentId: grandparent.id,
				});
				const child = await mkDoc({
					collectionId: col,
					parentDocumentId: parent.id,
				});

				const result = await reorderDocument(db, actor, grandparent.id, child.id, 'into');

				expect(result).toBeNull();
				// Tree must remain unchanged
				const reloaded = await findDocument(db, grandparent.id, teamId);
				expect(reloaded?.parentDocumentId).toBeNull();
			});

			it('rejects "before" when target sits inside id\'s subtree', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-cycle-before');
				const grandparent = await mkDoc({ collectionId: col });
				const parent = await mkDoc({
					collectionId: col,
					parentDocumentId: grandparent.id,
				});
				const sibling = await mkDoc({
					collectionId: col,
					parentDocumentId: parent.id,
				});

				// Trying to drop grandparent before `sibling` would re-parent
				// grandparent under `parent` → cycle (parent is a descendant of
				// grandparent).
				const result = await reorderDocument(
					db,
					actor,
					grandparent.id,
					sibling.id,
					'before'
				);

				expect(result).toBeNull();
				const reloaded = await findDocument(db, grandparent.id, teamId);
				expect(reloaded?.parentDocumentId).toBeNull();
			});
		});

		describe('error paths', () => {
			it('returns null when target does not exist', async () => {
				const db = getDb();
				const col = await mkCollection('reorder-no-target');
				const doc = await mkDoc({ collectionId: col });

				const result = await reorderDocument(
					db,
					actor,
					doc.id,
					'00000000-0000-0000-0000-000000000000',
					'before'
				);

				expect(result).toBeNull();
			});

			it('returns null when target belongs to a different team (tenant isolation)', async () => {
				const db = getDb();
				const otherSeed = await seedTestTeam('reorder-other-' + Date.now(), db);
				const otherCol = await createCollection(db, {
					name: 'Other Col',
					teamId: otherSeed.team.id,
					createdById: otherSeed.user.id,
				});
				const otherDoc = await createDocument(db, {
					teamId: otherSeed.team.id,
					createdById: otherSeed.user.id,
					collectionId: otherCol.id,
				});

				const myCol = await mkCollection('reorder-tenant');
				const myDoc = await mkDoc({ collectionId: myCol });

				const result = await reorderDocument(db, actor, myDoc.id, otherDoc.id, 'before');

				expect(result).toBeNull();
			});
		});

		describe('renumberSiblings', () => {
			it('rewrites sortOrder to multiples of 1000 in current order', async () => {
				const db = getDb();
				const col = await mkCollection('renumber');
				const a = await mkDoc({ collectionId: col });
				const b = await mkDoc({ collectionId: col });
				const c = await mkDoc({ collectionId: col });

				await renumberSiblings(db, null, col, teamId);

				const rows = await db
					.select({ id: documents.id, sortOrder: documents.sortOrder })
					.from(documents)
					.where(
						and(
							eq(documents.collectionId, col),
							isNull(documents.parentDocumentId),
							isNull(documents.deletedAt)
						)
					)
					.orderBy(asc(documents.sortOrder));

				expect(rows.map((r) => r.sortOrder)).toEqual([1000, 2000, 3000]);
				expect(rows.map((r) => r.id)).toEqual([a.id, b.id, c.id]);
			});

			it('triggers automatically when float gap collapses below threshold', async () => {
				const db = getDb();
				const col = await mkCollection('renumber-auto');
				const a = await mkDoc({ collectionId: col });
				const b = await mkDoc({ collectionId: col });

				// Force a microscopic gap manually so the next reorder lands inside REINDEX_THRESHOLD.
				await db.update(documents).set({ sortOrder: 1 }).where(eq(documents.id, a.id));
				await db.update(documents).set({ sortOrder: 1.0001 }).where(eq(documents.id, b.id));

				const c = await mkDoc({ collectionId: col });
				// Place c between a and b — gap will be ~0.00005, below REINDEX_THRESHOLD = 1.
				await reorderDocument(db, actor, c.id, b.id, 'before');

				const rows = await db
					.select({ id: documents.id, sortOrder: documents.sortOrder })
					.from(documents)
					.where(
						and(
							eq(documents.collectionId, col),
							isNull(documents.parentDocumentId),
							isNull(documents.deletedAt)
						)
					)
					.orderBy(asc(documents.sortOrder));

				// All sortOrders should now be clean multiples of 1000.
				expect(rows.every((r) => r.sortOrder % 1000 === 0)).toBe(true);
				expect(rows.map((r) => r.id)).toEqual([a.id, c.id, b.id]);
			});
		});

		// D-1: per-resource authz. A member with document.create but NO ACL on the
		// document must NOT be able to reorder/re-parent it (was an IDOR — only the
		// route capability was checked, never the ACL).
		it('denies a member without write access to the document (D-1, IDOR)', async () => {
			const db = getDb();
			const col = await mkCollection('reorder-authz');
			// OC-1: the deny-pin needs a restricted collection — an open one now
			// grants the team default to every member.
			await db.update(collections).set({ isRestricted: true }).where(eq(collections.id, col));
			const a = await mkDoc({ collectionId: col });
			const b = await mkDoc({ collectionId: col });
			const [member] = await db
				.insert(users)
				.values({
					email: `reorder-authz-${Date.now()}@example.com`,
					name: 'Member',
					teamId,
					role: 'member',
				})
				.returning();
			const memberActor = makeTestActor({
				userId: member!.id,
				teamId,
				capabilities: ['document.create'],
			});
			await expect(
				reorderDocument(db, memberActor, a.id, b.id, 'before')
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
			});
		});
	});

	describe('moveDocument', () => {
		const actor = () => makeTestActor({ userId, teamId, capabilities: ['document.create'] });

		async function mkCollection(label: string) {
			const db = getDb();
			const col = await createCollection(db, {
				name: `${label} ${Date.now()}-${Math.random()}`,
				teamId,
				createdById: userId,
			});
			return col.id;
		}

		async function collectionOf(docId: string): Promise<string | null> {
			const db = getDb();
			const [row] = await db
				.select({ collectionId: documents.collectionId })
				.from(documents)
				.where(and(eq(documents.id, docId), eq(documents.teamId, teamId)));
			return row?.collectionId ?? null;
		}

		async function parentOf(docId: string): Promise<string | null> {
			const db = getDb();
			const [row] = await db
				.select({ parentDocumentId: documents.parentDocumentId })
				.from(documents)
				.where(and(eq(documents.id, docId), eq(documents.teamId, teamId)));
			return row?.parentDocumentId ?? null;
		}

		it('moves a leaf document to another collection', async () => {
			const db = getDb();
			const from = await mkCollection('move-leaf-from');
			const to = await mkCollection('move-leaf-to');
			const doc = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: from,
			});

			const result = await moveDocument(db, actor(), doc.id, { collectionId: to });

			expect(result?.collectionId).toBe(to);
			expect(await collectionOf(doc.id)).toBe(to);
		});

		it('carries the whole subtree along when moving across collections', async () => {
			const db = getDb();
			const from = await mkCollection('move-subtree-from');
			const to = await mkCollection('move-subtree-to');
			const root = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: from,
			});
			const child = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: from,
				parentDocumentId: root.id,
			});
			const grandchild = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: from,
				parentDocumentId: child.id,
			});

			await moveDocument(db, actor(), root.id, { collectionId: to });

			// Every descendant follows the root into the new collection…
			expect(await collectionOf(root.id)).toBe(to);
			expect(await collectionOf(child.id)).toBe(to);
			expect(await collectionOf(grandchild.id)).toBe(to);
			// …while the tree shape (parent relationships) stays intact.
			expect(await parentOf(child.id)).toBe(root.id);
			expect(await parentOf(grandchild.id)).toBe(child.id);
		});

		it('does not touch descendants of a soft-deleted branch', async () => {
			const db = getDb();
			const from = await mkCollection('move-trashed-from');
			const to = await mkCollection('move-trashed-to');
			const root = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: from,
			});
			const child = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: from,
				parentDocumentId: root.id,
			});
			// User trashed the child before moving the parent — it must stay put.
			await deleteDocument(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				child.id
			);

			await moveDocument(db, actor(), root.id, { collectionId: to });

			expect(await collectionOf(root.id)).toBe(to);
			expect(await collectionOf(child.id)).toBe(from);
		});
	});

	describe('copyDocument', () => {
		const actor = () => makeTestActor({ userId, teamId, isSystemAdmin: true });

		it('shallow-copies a document in place with a "(copy)" title', async () => {
			const db = getDb();
			const src = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'Original',
			});

			const copy = await copyDocument(db, actor(), src.id);
			expect(copy).not.toBeNull();
			expect(copy!.id).not.toBe(src.id);
			expect(copy!.title).toBe('Original (copy)');
			expect(copy!.collectionId).toBe(collectionId);
			expect(copy!.parentDocumentId).toBeNull();

			// Source is untouched.
			const stillThere = await findDocument(db, src.id, teamId);
			expect(stillThere?.title).toBe('Original');
		});

		it('does NOT copy children without includeChildren', async () => {
			const db = getDb();
			const parent = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'Parent',
			});
			await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: parent.id,
				title: 'Child',
			});

			const copy = await copyDocument(db, actor(), parent.id);
			const copyChildren = await db
				.select()
				.from(documents)
				.where(and(eq(documents.parentDocumentId, copy!.id), isNull(documents.deletedAt)));
			expect(copyChildren).toHaveLength(0);
		});

		it('deep-copies the subtree with includeChildren, re-parenting under the copy', async () => {
			const db = getDb();
			const parent = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'Root',
			});
			const childA = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: parent.id,
				title: 'A',
			});
			await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: parent.id,
				title: 'B',
			});
			await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: childA.id,
				title: 'A1',
			});

			const copy = await copyDocument(db, actor(), parent.id, { includeChildren: true });
			expect(copy).not.toBeNull();

			const copyChildren = await db
				.select()
				.from(documents)
				.where(and(eq(documents.parentDocumentId, copy!.id), isNull(documents.deletedAt)))
				.orderBy(asc(documents.title));
			expect(copyChildren.map((c) => c.title)).toEqual(['A', 'B']);

			// The grandchild was copied under the copied "A", not the original.
			const copiedA = copyChildren.find((c) => c.title === 'A')!;
			const grandkids = await db
				.select()
				.from(documents)
				.where(
					and(eq(documents.parentDocumentId, copiedA.id), isNull(documents.deletedAt))
				);
			expect(grandkids.map((g) => g.title)).toEqual(['A1']);

			// Originals untouched: the source parent still has exactly its two children.
			const origChildren = await db
				.select()
				.from(documents)
				.where(and(eq(documents.parentDocumentId, parent.id), isNull(documents.deletedAt)));
			expect(origChildren).toHaveLength(2);
		});

		it('copies into a target parent', async () => {
			const db = getDb();
			const src = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'Movable',
			});
			const target = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'Target',
			});

			const copy = await copyDocument(db, actor(), src.id, { parentDocumentId: target.id });
			expect(copy!.parentDocumentId).toBe(target.id);
		});

		it('honors a title override', async () => {
			const db = getDb();
			const src = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'Whatever',
			});
			const copy = await copyDocument(db, actor(), src.id, { title: 'Renamed Copy' });
			expect(copy!.title).toBe('Renamed Copy');
		});

		it("refuses a deep copy into the source's own descendant", async () => {
			const db = getDb();
			const parent = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				title: 'P',
			});
			const child = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId,
				parentDocumentId: parent.id,
				title: 'C',
			});

			const result = await copyDocument(db, actor(), parent.id, {
				parentDocumentId: child.id,
				includeChildren: true,
			});
			expect(result).toBeNull();
		});
	});
});

describe('D-3 — restricted-collection read filter on trash/archive/sidebar readers', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let excludedId: string;
	let restrictedDocId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('d3-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		excludedId = takeFirst(
			await db
				.insert(users)
				.values({ email: `d3-excl-${Date.now()}@example.com`, name: 'Excluded', teamId })
				.returning(),
			'd3 excluded'
		).id;

		const restricted = await createCollection(db, {
			name: 'Restricted',
			teamId,
			createdById: ownerId,
		});
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restricted.id));

		const doc = await createDocument(db, {
			title: 'Secret',
			teamId,
			collectionId: restricted.id,
			createdById: ownerId,
		});
		restrictedDocId = doc.id;
	});

	const access = (userId: string) => ({ userId, teamId, isSystemAdmin: false });

	it('hides a restricted-collection doc from an excluded member in the sidebar', async () => {
		const db = getDb();
		const owned = await listSidebarDocuments(db, access(ownerId));
		expect(owned.some((d) => d.id === restrictedDocId)).toBe(true); // owner sees it
		const excluded = await listSidebarDocuments(db, access(excludedId));
		expect(excluded.some((d) => d.id === restrictedDocId)).toBe(false); // member does not
	});

	it('hides a restricted-collection doc from an excluded member in the archive', async () => {
		const db = getDb();
		await archiveDocument(
			db,
			makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true }),
			restrictedDocId
		);
		const excluded = await listArchivedDocuments(db, access(excludedId));
		expect(excluded.some((d) => d.id === restrictedDocId)).toBe(false);
		const owned = await listArchivedDocuments(db, access(ownerId));
		expect(owned.some((d) => d.id === restrictedDocId)).toBe(true);
	});
});
