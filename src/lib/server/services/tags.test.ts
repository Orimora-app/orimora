import { describe, it, expect, beforeAll } from 'vitest';
import {
	createTag,
	listTags,
	listVisibleTags,
	listDocumentTags,
	addTagToDocument,
	setCollectionTags,
	listCollectionTags,
	updateTag,
	deleteTag,
	removeTagFromDocument,
} from './tags';
import { setTagPermission } from './tag-permissions';
import { addGroupMember, createGroup } from './groups';

/** Hilfsfunktion: erstellt Tags by name + setzt sie für ein Dokument (ersetzt alte) */
async function setDocumentTagsByName(
	db: import('#lib/server/db/index.ts').DbOrTx,
	actor: import('./access-control').ServiceActor,
	docId: string,
	names: string[]
) {
	const { documentTags } = await import('#lib/server/db/schema/index.ts');
	const { eq } = await import('drizzle-orm');
	await db.delete(documentTags).where(eq(documentTags.documentId, docId));
	for (const name of names) {
		const tag = await createTag(db, actor, name);
		await addTagToDocument(db, actor, docId, tag.id);
	}
}
import { createDocument } from './documents';
import { createCollection } from './collections';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { users, collections } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

const FULL_TAG_CAPS: Capability[] = [
	'tag.create',
	'tag.use',
	'tag.manage',
	'tag.manage_permissions',
	'collection.create',
	'document.create',
];

describe('Tags Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;
	let actor: import('./access-control').ServiceActor;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('tags-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, {
			name: 'Tag-Test-Col',
			teamId,
			createdById: userId,
		});
		collectionId = col.id;
		actor = makeTestActor({ userId, teamId, capabilities: FULL_TAG_CAPS });
	});

	describe('createTag', () => {
		it('creates a new tag', async () => {
			const db = getDb();
			const tag = await createTag(db, actor, 'Engineering');
			expect(tag.name).toBe('engineering');
			expect(tag.teamId).toBe(teamId);
		});

		it('returns the existing tag (idempotent)', async () => {
			const db = getDb();
			const t1 = await createTag(db, actor, 'idempotent');
			const t2 = await createTag(db, actor, 'Idempotent');
			expect(t1.id).toBe(t2.id);
		});

		it('A3-M-37: concurrent create-or-reuse converges on one row (no duplicate, no throw)', async () => {
			const db = getDb();
			const name = `race-tag-${Date.now()}`;
			const results = await Promise.allSettled(
				Array.from({ length: 6 }, () => createTag(db, actor, name))
			);
			// ON CONFLICT DO NOTHING + re-select → no unique-violation throw.
			const ok = results.filter(
				(r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createTag>>> =>
					r.status === 'fulfilled'
			);
			expect(ok.length).toBe(6);
			// All callers see the same tag id, and only one row exists.
			expect(new Set(ok.map((r) => r.value.id)).size).toBe(1);

			const { tags } = await import('#lib/server/db/schema/index.ts');
			const { eq, and } = await import('drizzle-orm');
			const rows = await db
				.select({ id: tags.id })
				.from(tags)
				.where(and(eq(tags.teamId, teamId), eq(tags.name, name)));
			expect(rows).toHaveLength(1);
		});

		it('normalizes tag names to lowercase', async () => {
			const db = getDb();
			const tag = await createTag(db, actor, '  UPPERCASE  ');
			expect(tag.name).toBe('uppercase');
		});

		it('stores an optional color for a new tag', async () => {
			const db = getDb();
			const name = `colored-${Date.now()}`;
			const tag = await createTag(db, actor, name, '#2563eb');
			expect(tag.color).toBe('#2563eb');
		});

		it('does not change the color on idempotent create', async () => {
			const db = getDb();
			const name = `same-color-${Date.now()}`;
			const a = await createTag(db, actor, name, '#ef4444');
			const b = await createTag(db, actor, name, '#16a34a');
			expect(a.id).toBe(b.id);
			expect(b.color).toBe('#ef4444');
		});

		it('blocks viewer without tag.create cap (NO_CAPABILITY)', async () => {
			const db = getDb();
			const viewer = makeTestActor({ userId, teamId, capabilities: [] });
			await expect(createTag(db, viewer, 'no-cap-tag')).rejects.toMatchObject({
				code: 'NO_CAPABILITY',
				capability: 'tag.create',
			});
		});
	});

	describe('updateTag', () => {
		it('sets and clears the color', async () => {
			const db = getDb();
			const tag = await createTag(db, actor, `upd-color-${Date.now()}`);
			const set = await updateTag(db, actor, tag.id, { color: '#db2777' });
			if (set === 'duplicate') throw new Error('Expected tag row');
			expect(set.color).toBe('#db2777');
			const cleared = await updateTag(db, actor, tag.id, { color: null });
			if (cleared === 'duplicate') throw new Error('Expected tag row');
			expect(cleared.color).toBeNull();
		});

		it('throws NOT_FOUND on cross-team tag', async () => {
			const db = getDb();
			const seed = await seedTestTeam('tag-upd-other-' + Date.now(), db);
			const otherTag = await createTag(
				db,
				makeTestActor({
					userId: seed.user.id,
					teamId: seed.team.id,
					capabilities: FULL_TAG_CAPS,
				}),
				'other-tag'
			);
			await expect(
				updateTag(db, actor, otherTag.id, { color: '#000000' })
			).rejects.toMatchObject({ code: 'NOT_FOUND' });
		});

		it('blocks restricted tag without ACL grant (NO_PERMISSION)', async () => {
			const db = getDb();
			const restrictedTag = await createTag(db, actor, `restricted-upd-${Date.now()}`);
			// Tag becomes restricted via owner-only ACL.
			await setTagPermission(db, teamId, {
				tagId: restrictedTag.id,
				permission: 'admin',
				userId,
			});
			// A second member with cap but no ACL grant must be rejected.
			const otherUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `other-upd-${Date.now()}@example.com`,
						name: 'Other Updater',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:otherUpdater'
			);
			const otherActor = makeTestActor({
				userId: otherUser.id,
				teamId,
				capabilities: ['tag.manage'], // no tag.manage_permissions bypass
			});
			await expect(
				updateTag(db, otherActor, restrictedTag.id, { color: '#000000' })
			).rejects.toMatchObject({ code: 'NO_PERMISSION' });
		});
	});

	describe('deleteTag (F-03-028b regression)', () => {
		it('admins can delete tags', async () => {
			const db = getDb();
			const tag = await createTag(db, actor, `del-${Date.now()}`);
			const result = await deleteTag(db, actor, tag.id);
			expect(result.id).toBe(tag.id);
		});

		it('blocks delete on restricted tag without admin-level ACL (NO_PERMISSION)', async () => {
			const db = getDb();
			const restricted = await createTag(db, actor, `restricted-del-${Date.now()}`);
			await setTagPermission(db, teamId, {
				tagId: restricted.id,
				permission: 'admin',
				userId,
			});
			const otherUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `other-del-${Date.now()}@example.com`,
						name: 'Other Deleter',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:otherDeleter'
			);
			const otherActor = makeTestActor({
				userId: otherUser.id,
				teamId,
				capabilities: ['tag.manage'],
			});
			await expect(deleteTag(db, otherActor, restricted.id)).rejects.toMatchObject({
				code: 'NO_PERMISSION',
			});
		});

		it('tag.manage_permissions cap bypasses ACL on delete', async () => {
			const db = getDb();
			const restricted = await createTag(db, actor, `restricted-del-bypass-${Date.now()}`);
			await setTagPermission(db, teamId, {
				tagId: restricted.id,
				permission: 'admin',
				userId,
			});
			const otherUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `other-del-bypass-${Date.now()}@example.com`,
						name: 'Tag Admin',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:otherDelBypass'
			);
			const tagAdmin = makeTestActor({
				userId: otherUser.id,
				teamId,
				capabilities: ['tag.manage', 'tag.manage_permissions'],
			});
			const result = await deleteTag(db, tagAdmin, restricted.id);
			expect(result.id).toBe(restricted.id);
		});
	});

	describe('listTags', () => {
		it('returns all tags of the team', async () => {
			const db = getDb();
			await createTag(db, actor, `list-tag-${Date.now()}`);
			const result = await listTags(db, teamId);
			expect(result.length).toBeGreaterThanOrEqual(1);
			expect(result.every((t) => t.teamId === teamId)).toBe(true);
		});

		it('does not return tags from other teams', async () => {
			const db = getDb();
			const { team: other, user: otherUser } = await seedTestTeam(
				'tags-other-' + Date.now(),
				db
			);
			const otherActor = makeTestActor({
				userId: otherUser.id,
				teamId: other.id,
				capabilities: FULL_TAG_CAPS,
			});
			await createTag(db, otherActor, 'foreign-tag');

			const result = await listTags(db, teamId);
			expect(result.every((t) => t.teamId !== other.id)).toBe(true);
		});

		it('includes documentCount', async () => {
			const db = getDb();
			const tag = await createTag(db, actor, `counted-${Date.now()}`);
			const doc = await createDocument(db, { teamId, createdById: userId, collectionId });
			await addTagToDocument(db, actor, doc.id, tag.id);

			const result = await listTags(db, teamId);
			const found = result.find((t) => t.id === tag.id);
			expect(found?.documentCount).toBe(1);
		});
	});

	// F-03-033 — restricted-tag-name leak fixed by `listVisibleTags`.
	// Five scenarios cover the full visibility-decision tree from the
	// service JSDoc; each runs against its own seeded team so failures
	// pinpoint the broken branch without per-test fixture coupling.
	describe('listVisibleTags (F-03-033 ACL filter)', () => {
		it('public (no-ACL) tag is visible to a baseline member', async () => {
			const db = getDb();
			const { team, user: member } = await seedTestTeam(`vis-public-${Date.now()}`, db);
			const adminActor = makeTestActor({
				userId: member.id,
				teamId: team.id,
				isSystemAdmin: true,
			});
			const tag = await createTag(db, adminActor, `public-${Date.now()}`);

			const memberActor = makeTestActor({
				userId: member.id,
				teamId: team.id,
				capabilities: [],
			});
			const visible = await listVisibleTags(db, memberActor);
			expect(visible.some((t) => t.id === tag.id)).toBe(true);
		});

		it('restricted tag is HIDDEN from a member without ACL grant', async () => {
			const db = getDb();
			const { team, user: owner } = await seedTestTeam(`vis-hidden-${Date.now()}`, db);
			const ownerActor = makeTestActor({
				userId: owner.id,
				teamId: team.id,
				isSystemAdmin: true,
			});
			const restricted = await createTag(db, ownerActor, `secret-${Date.now()}`);
			const outsider = takeFirst(
				await db
					.insert(users)
					.values({
						email: `outsider-${Date.now()}@x`,
						name: 'Outsider',
						teamId: team.id,
						role: 'member',
					})
					.returning()
			);
			await setTagPermission(db, team.id, {
				tagId: restricted.id,
				userId: owner.id,
				permission: 'admin',
			});

			const outsiderActor = makeTestActor({
				userId: outsider.id,
				teamId: team.id,
				capabilities: [],
			});
			const visible = await listVisibleTags(db, outsiderActor);
			expect(visible.some((t) => t.id === restricted.id)).toBe(false);
		});

		it('direct user ACL makes a restricted tag visible', async () => {
			const db = getDb();
			const { team, user: owner } = await seedTestTeam(`vis-direct-${Date.now()}`, db);
			const ownerActor = makeTestActor({
				userId: owner.id,
				teamId: team.id,
				isSystemAdmin: true,
			});
			const restricted = await createTag(db, ownerActor, `direct-${Date.now()}`);
			const grantee = takeFirst(
				await db
					.insert(users)
					.values({
						email: `grantee-${Date.now()}@x`,
						name: 'Grantee',
						teamId: team.id,
						role: 'member',
					})
					.returning()
			);
			await setTagPermission(db, team.id, {
				tagId: restricted.id,
				userId: grantee.id,
				permission: 'read_only',
			});

			const granteeActor = makeTestActor({
				userId: grantee.id,
				teamId: team.id,
				capabilities: [],
			});
			const visible = await listVisibleTags(db, granteeActor);
			expect(visible.some((t) => t.id === restricted.id)).toBe(true);
		});

		it('group ACL makes a restricted tag visible to all group members', async () => {
			const db = getDb();
			const { team, user: owner } = await seedTestTeam(`vis-group-${Date.now()}`, db);
			const ownerActor = makeTestActor({
				userId: owner.id,
				teamId: team.id,
				isSystemAdmin: true,
			});
			const restricted = await createTag(db, ownerActor, `grouped-${Date.now()}`);

			const member = takeFirst(
				await db
					.insert(users)
					.values({
						email: `gm-${Date.now()}@x`,
						name: 'Group Member',
						teamId: team.id,
						role: 'member',
					})
					.returning()
			);
			const group = await createGroup(db, team.id, owner.id, {
				name: `Engineering-${Date.now()}`,
			});
			await addGroupMember(db, group.id, member.id);
			await setTagPermission(db, team.id, {
				tagId: restricted.id,
				groupId: group.id,
				permission: 'read_write',
			});

			const memberActor = makeTestActor({
				userId: member.id,
				teamId: team.id,
				capabilities: [],
			});
			const visible = await listVisibleTags(db, memberActor);
			expect(visible.some((t) => t.id === restricted.id)).toBe(true);
		});

		it('`tag.manage_permissions` holder sees ALL restricted tags (admin bypass)', async () => {
			const db = getDb();
			const { team, user: owner } = await seedTestTeam(`vis-bypass-${Date.now()}`, db);
			const ownerActor = makeTestActor({
				userId: owner.id,
				teamId: team.id,
				isSystemAdmin: true,
			});
			const restricted = await createTag(db, ownerActor, `restricted-${Date.now()}`);
			await setTagPermission(db, team.id, {
				tagId: restricted.id,
				userId: owner.id,
				permission: 'admin',
			});

			const tagAdminUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `tagadmin-${Date.now()}@x`,
						name: 'Tag Admin',
						teamId: team.id,
						role: 'member',
					})
					.returning()
			);
			const tagAdminActor = makeTestActor({
				userId: tagAdminUser.id,
				teamId: team.id,
				capabilities: ['tag.manage_permissions'],
			});
			const visible = await listVisibleTags(db, tagAdminActor);
			expect(visible.some((t) => t.id === restricted.id)).toBe(true);
		});
	});

	describe('addTagToDocument / removeTagFromDocument', () => {
		it('blocks non-owner without document write-permission', async () => {
			const db = getDb();
			const { eq } = await import('drizzle-orm');
			const tag = await createTag(db, actor, `doc-tag-${Date.now()}`);
			// OC-1: the deny-pin needs a restricted collection — an open one now
			// grants the team default to every member.
			const restrictedCol = await createCollection(db, {
				name: `tag-authz-${Date.now()}`,
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restrictedCol.id));
			const doc = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: restrictedCol.id,
			});

			const otherUser = takeFirst(
				await db
					.insert(users)
					.values({
						email: `doc-stranger-${Date.now()}@example.com`,
						name: 'Doc Stranger',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:docStranger'
			);
			const stranger = makeTestActor({
				userId: otherUser.id,
				teamId,
				capabilities: ['tag.use', 'document.create'], // no doc ACL
			});
			await expect(addTagToDocument(db, stranger, doc.id, tag.id)).rejects.toMatchObject({
				code: 'NO_PERMISSION',
			});
		});

		it('blocks restricted-tag attach without ACL grant', async () => {
			const db = getDb();
			const restrictedTag = await createTag(db, actor, `restricted-attach-${Date.now()}`);
			await setTagPermission(db, teamId, {
				tagId: restrictedTag.id,
				permission: 'admin',
				userId, // only the owner has ACL
			});
			const doc = await createDocument(db, { teamId, createdById: userId, collectionId });

			// Make a second user that owns a different doc — they can write the doc
			// but lack ACL on the restricted tag.
			const other = takeFirst(
				await db
					.insert(users)
					.values({
						email: `attach-stranger-${Date.now()}@example.com`,
						name: 'Attach Stranger',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:attachStranger'
			);
			const ownDoc = await createDocument(db, {
				teamId,
				createdById: other.id,
				collectionId,
			});
			const stranger = makeTestActor({
				userId: other.id,
				teamId,
				capabilities: ['tag.use', 'document.create'],
			});
			await expect(
				addTagToDocument(db, stranger, ownDoc.id, restrictedTag.id)
			).rejects.toMatchObject({ code: 'NO_PERMISSION' });
			// Sanity: the owner (full caps) can attach.
			await addTagToDocument(db, actor, doc.id, restrictedTag.id);
		});

		it('removeTagFromDocument enforces same dual-write check', async () => {
			const db = getDb();
			const { eq } = await import('drizzle-orm');
			const tag = await createTag(db, actor, `rm-tag-${Date.now()}`);
			// OC-1: deny-pin on a restricted collection (see above).
			const restrictedCol = await createCollection(db, {
				name: `rm-authz-${Date.now()}`,
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restrictedCol.id));
			const doc = await createDocument(db, {
				teamId,
				createdById: userId,
				collectionId: restrictedCol.id,
			});
			await addTagToDocument(db, actor, doc.id, tag.id);

			const stranger = takeFirst(
				await db
					.insert(users)
					.values({
						email: `rm-stranger-${Date.now()}@example.com`,
						name: 'Remove Stranger',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:rmStranger'
			);
			const strangerActor = makeTestActor({
				userId: stranger.id,
				teamId,
				capabilities: ['tag.use', 'document.create'],
			});
			await expect(
				removeTagFromDocument(db, strangerActor, doc.id, tag.id)
			).rejects.toMatchObject({ code: 'NO_PERMISSION' });

			// Owner removes successfully (idempotent).
			const removed = await removeTagFromDocument(db, actor, doc.id, tag.id);
			expect(removed).not.toBeNull();
			const noop = await removeTagFromDocument(db, actor, doc.id, tag.id);
			expect(noop).toBeNull();
		});
	});

	describe('setDocumentTagsByName (test helper)', () => {
		it('sets tags for a document', async () => {
			const db = getDb();
			const doc = await createDocument(db, { teamId, createdById: userId, collectionId });
			await setDocumentTagsByName(db, actor, doc.id, ['alpha', 'beta']);

			const result = await listDocumentTags(db, doc.id, teamId);
			const names = result.map((t) => t.name);
			expect(names).toContain('alpha');
			expect(names).toContain('beta');
		});

		it('replaces tags on a repeated call', async () => {
			const db = getDb();
			const doc = await createDocument(db, { teamId, createdById: userId, collectionId });
			await setDocumentTagsByName(db, actor, doc.id, ['old']);
			await setDocumentTagsByName(db, actor, doc.id, ['new']);

			const result = await listDocumentTags(db, doc.id, teamId);
			const names = result.map((t) => t.name);
			expect(names).not.toContain('old');
			expect(names).toContain('new');
		});

		it('clears tags when an empty array is passed', async () => {
			const db = getDb();
			const doc = await createDocument(db, { teamId, createdById: userId, collectionId });
			await setDocumentTagsByName(db, actor, doc.id, ['removeme']);
			await setDocumentTagsByName(db, actor, doc.id, []);

			const result = await listDocumentTags(db, doc.id, teamId);
			expect(result).toHaveLength(0);
		});
	});

	describe('setCollectionTags + listCollectionTags', () => {
		it('sets and reads tags for a collection', async () => {
			const db = getDb();
			await setCollectionTags(db, actor, collectionId, ['devops', 'infrastructure']);

			const result = await listCollectionTags(db, collectionId, teamId);
			const names = result.map((t) => t.name);
			expect(names).toContain('devops');
			expect(names).toContain('infrastructure');
		});

		it('replaces collection tags on a repeated call', async () => {
			const db = getDb();
			await setCollectionTags(db, actor, collectionId, ['old-col-tag']);
			await setCollectionTags(db, actor, collectionId, ['new-col-tag']);

			const result = await listCollectionTags(db, collectionId, teamId);
			const names = result.map((t) => t.name);
			expect(names).not.toContain('old-col-tag');
			expect(names).toContain('new-col-tag');
		});

		it('blocks restricted-tag attach in bulk replace (NO_PERMISSION)', async () => {
			const db = getDb();
			const restricted = await createTag(db, actor, `col-restricted-${Date.now()}`);
			await setTagPermission(db, teamId, {
				tagId: restricted.id,
				permission: 'admin',
				userId,
			});

			// Make a second user with cap but no ACL.
			const other = takeFirst(
				await db
					.insert(users)
					.values({
						email: `col-stranger-${Date.now()}@example.com`,
						name: 'Col Stranger',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:colStranger'
			);
			const ownCollection = await createCollection(db, {
				name: 'Stranger-Col-' + Date.now(),
				teamId,
				createdById: other.id,
			});
			const stranger = makeTestActor({
				userId: other.id,
				teamId,
				capabilities: ['collection.create', 'tag.use', 'tag.create'],
			});

			await expect(
				setCollectionTags(db, stranger, ownCollection.id, [restricted.name])
			).rejects.toMatchObject({ code: 'NO_PERMISSION' });
		});

		it('blocks restricted-tag detach in bulk replace (NO_PERMISSION)', async () => {
			const db = getDb();
			// Owner attaches a restricted tag to a fresh collection.
			const restricted = await createTag(db, actor, `col-detach-restricted-${Date.now()}`);
			const sharedCol = await createCollection(db, {
				name: 'Shared-Col-' + Date.now(),
				teamId,
				createdById: userId,
			});
			await setCollectionTags(db, actor, sharedCol.id, [restricted.name]);
			// Make the tag restricted retroactively (owner-only).
			await setTagPermission(db, teamId, {
				tagId: restricted.id,
				permission: 'admin',
				userId,
			});

			// A different member with collection write but no tag-ACL tries to
			// REPLACE (= detach the restricted tag) — must fail.
			const other = takeFirst(
				await db
					.insert(users)
					.values({
						email: `col-detach-stranger-${Date.now()}@example.com`,
						name: 'Detach Stranger',
						teamId,
						role: 'member',
					})
					.returning(),
				'tags:colDetachStranger'
			);
			// Grant collection write to the stranger via direct ACL.
			const { collectionPermissions } = await import('#lib/server/db/schema/index.ts');
			await db.insert(collectionPermissions).values({
				collectionId: sharedCol.id,
				teamId,
				userId: other.id,
				permission: 'read_write',
			});
			const stranger = makeTestActor({
				userId: other.id,
				teamId,
				capabilities: ['collection.create', 'tag.use'],
			});

			await expect(setCollectionTags(db, stranger, sharedCol.id, [])).rejects.toMatchObject({
				code: 'NO_PERMISSION',
			});
		});
	});
});
