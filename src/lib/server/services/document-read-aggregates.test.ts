/**
 * A3-H-12/13 + A3-M-17 — restricted-collection read gate on the document-loader
 * aggregate read paths: child documents, backlinks, @-mention suggestions, and
 * the breadcrumb ancestor chain. Each must hide a restricted-collection document
 * (title/id/content) from a team member excluded from that collection, while
 * still surfacing it to the document's owner.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { getDocumentBreadcrumb } from './document-breadcrumb';
import { listChildDocuments } from './document-queries';
import { getBacklinks } from './backlinks';
import { suggestMentionItems } from './mentions-suggest';
import { collections, documentLinks, users, type User } from '#lib/server/db/schema/index.ts';
import type { ReadAccessContext } from './access-control';

describe('Restricted-collection read gate — document-loader aggregates', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let owner: User;
	let ownerAccess: ReadAccessContext;
	let excludedAccess: ReadAccessContext;

	let openParentId: string; // unrestricted parent doc
	let restrictedChildId: string; // child of openParent, in a restricted collection
	let restrictedTargetId: string; // restricted doc that links TO the open doc
	let openDocId: string; // unrestricted doc, link target for backlinks

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('read-aggregates-' + Date.now(), db);
		teamId = seed.team.id;
		owner = seed.user;
		ownerAccess = { userId: owner.id, teamId, isSystemAdmin: false };

		const excluded = takeFirst(
			await db
				.insert(users)
				.values({
					email: `excluded-agg-${Date.now()}@example.com`,
					name: 'Excluded',
					teamId,
					isSystemAdmin: false,
				})
				.returning(),
			'seed excluded'
		);
		excludedAccess = { userId: excluded.id, teamId, isSystemAdmin: false };

		const open = await createCollection(db, { name: 'Open', teamId, createdById: owner.id });
		const restricted = await createCollection(db, {
			name: 'Restricted',
			teamId,
			createdById: owner.id,
		});
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restricted.id));

		openParentId = (
			await createDocument(db, {
				title: 'Open parent',
				teamId,
				collectionId: open.id,
				createdById: owner.id,
			})
		).id;

		restrictedChildId = (
			await createDocument(db, {
				title: 'Secret child',
				teamId,
				collectionId: restricted.id,
				parentDocumentId: openParentId,
				createdById: owner.id,
			})
		).id;

		openDocId = (
			await createDocument(db, {
				title: 'Open doc',
				teamId,
				collectionId: open.id,
				createdById: owner.id,
			})
		).id;

		restrictedTargetId = (
			await createDocument(db, {
				title: 'SecretBacklinkSource',
				teamId,
				collectionId: restricted.id,
				createdById: owner.id,
			})
		).id;

		// restrictedTarget links TO openDoc → shows as a backlink of openDoc.
		await db
			.insert(documentLinks)
			.values({ sourceId: restrictedTargetId, targetId: openDocId, teamId });
	});

	describe('listChildDocuments', () => {
		it('hides a restricted-collection child from an excluded member', async () => {
			const rows = await listChildDocuments(getDb(), openParentId, teamId, excludedAccess);
			expect(rows.find((r) => r.id === restrictedChildId)).toBeUndefined();
		});
		it('shows the restricted child to the owner', async () => {
			const rows = await listChildDocuments(getDb(), openParentId, teamId, ownerAccess);
			expect(rows.find((r) => r.id === restrictedChildId)).toBeDefined();
		});
	});

	describe('getBacklinks', () => {
		it('hides a restricted-collection backlink source from an excluded member', async () => {
			const rows = await getBacklinks(getDb(), openDocId, teamId, excludedAccess);
			expect(rows.find((r) => r.id === restrictedTargetId)).toBeUndefined();
		});
		it('shows the restricted backlink source to the owner', async () => {
			const rows = await getBacklinks(getDb(), openDocId, teamId, ownerAccess);
			expect(rows.find((r) => r.id === restrictedTargetId)).toBeDefined();
		});
	});

	describe('suggestMentionItems', () => {
		it('does not suggest a restricted-collection doc title to an excluded member', async () => {
			const items = await suggestMentionItems(
				getDb(),
				teamId,
				'SecretBacklink',
				14,
				excludedAccess
			);
			expect(items.find((i) => i.id === `doc:${restrictedTargetId}`)).toBeUndefined();
		});
		it('suggests the restricted doc to the owner', async () => {
			const items = await suggestMentionItems(
				getDb(),
				teamId,
				'SecretBacklink',
				14,
				ownerAccess
			);
			expect(items.find((i) => i.id === `doc:${restrictedTargetId}`)).toBeDefined();
		});
	});

	describe('getDocumentBreadcrumb', () => {
		it('omits a restricted ancestor title for an excluded member', async () => {
			// A doc whose parent (restrictedChild) lives in a restricted collection.
			const grandchild = await createDocument(getDb(), {
				title: 'Grandchild',
				teamId,
				collectionId: openParentId ? null : null,
				parentDocumentId: restrictedChildId,
				createdById: owner.id,
			});
			const crumbs = await getDocumentBreadcrumb(
				getDb(),
				grandchild.id,
				teamId,
				excludedAccess
			);
			expect(crumbs.find((c) => c.id === restrictedChildId)).toBeUndefined();
		});
	});
});
