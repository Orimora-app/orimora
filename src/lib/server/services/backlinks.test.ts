import { describe, it, expect, beforeAll } from 'vitest';
import { saveDocumentContent } from './legacy-body-write';
import { updateDocumentLinks, getBacklinks } from './backlinks';
import { createDocument } from './documents';
import { copyDocument, duplicateDocument } from './document-copy';
import { createCollection } from './collections';
import type { ServiceActor } from './access-control';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

/** Builds a TipTap doc whose only content is a link to `targetId`. */
function docLinkingTo(targetId: string): Record<string, unknown> {
	return {
		type: 'doc',
		content: [
			{
				type: 'paragraph',
				content: [
					{
						type: 'text',
						text: 'See it',
						marks: [{ type: 'link', attrs: { href: `/doc/${targetId}` } }],
					},
				],
			},
		],
	};
}

// ── Unit Tests: Link extraction ───────────────────────────────────────────────

describe('extractLinkedIds (via updateDocumentLinks)', () => {
	// We test the extraction indirectly via updateDocumentLinks + getBacklinks.
	// The regex logic is covered by various content formats.
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('bl-unit-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'BL-Unit', teamId, createdById: userId });
		collectionId = col.id;
	});

	it('extracts a simple /doc/<uuid> link', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Target',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Source',
		});

		const content = JSON.stringify({
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'text',
							text: 'See ',
							marks: [{ type: 'link', attrs: { href: `/doc/${target.id}` } }],
						},
					],
				},
			],
		});

		await updateDocumentLinks(db, source.id, teamId, content);
		const backlinks = await getBacklinks(db, target.id, teamId);

		expect(backlinks.some((b) => b.id === source.id)).toBe(true);
	});

	it('extracts a document @-mention (doc:<uuid>)', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Mention-Target',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Mention-Source',
		});

		// Editor serialises a document @-mention as a node whose `id` attribute is
		// `doc:<uuid>` (see suggest.mentions). This must produce a backlink too.
		const content = JSON.stringify({
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'See ' },
						{
							type: 'mention',
							attrs: {
								id: `doc:${target.id}`,
								label: 'Mention-Target',
								mentionSuggestionChar: '@',
							},
						},
					],
				},
			],
		});

		await updateDocumentLinks(db, source.id, teamId, content);
		const backlinks = await getBacklinks(db, target.id, teamId);

		expect(backlinks.some((b) => b.id === source.id)).toBe(true);
	});

	it('ignores user mentions (user:<uuid>)', async () => {
		const db = getDb();
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'User-Mention-Source',
		});

		// A user mention (`user:<uuid>`) must NOT create a document backlink.
		const content = JSON.stringify({
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{
							type: 'mention',
							attrs: { id: `user:${userId}`, label: 'Someone' },
						},
					],
				},
			],
		});

		await updateDocumentLinks(db, source.id, teamId, content);
		const backlinks = await getBacklinks(db, userId, teamId);

		expect(backlinks.some((b) => b.id === source.id)).toBe(false);
	});

	it('extracts multiple links in a single document', async () => {
		const db = getDb();
		const t1 = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'T1',
		});
		const t2 = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'T2',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Multi-Source',
		});

		const content = `/doc/${t1.id} and /doc/${t2.id}`;
		await updateDocumentLinks(db, source.id, teamId, content);

		const bl1 = await getBacklinks(db, t1.id, teamId);
		const bl2 = await getBacklinks(db, t2.id, teamId);

		expect(bl1.some((b) => b.id === source.id)).toBe(true);
		expect(bl2.some((b) => b.id === source.id)).toBe(true);
	});

	it('ignores self-links (source === target)', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Self-ref',
		});

		await updateDocumentLinks(db, doc.id, teamId, `/doc/${doc.id}`);
		const backlinks = await getBacklinks(db, doc.id, teamId);

		expect(backlinks.every((b) => b.id !== doc.id)).toBe(true);
	});

	it('ignores UUIDs from other teams (security)', async () => {
		const db = getDb();
		// A foreign UUID that does not exist in this team
		const fakeId = '00000000-dead-beef-0000-000000000001';
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Hacker',
		});

		await updateDocumentLinks(db, source.id, teamId, `/doc/${fakeId}`);
		const backlinks = await getBacklinks(db, fakeId, teamId);

		expect(backlinks).toHaveLength(0);
	});

	it('deletes stale links on update', async () => {
		const db = getDb();
		const old = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Old-Target',
		});
		const neu = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'New-Target',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Updater',
		});

		// First link to old
		await updateDocumentLinks(db, source.id, teamId, `/doc/${old.id}`);
		expect((await getBacklinks(db, old.id, teamId)).some((b) => b.id === source.id)).toBe(true);

		// Then switch to neu
		await updateDocumentLinks(db, source.id, teamId, `/doc/${neu.id}`);

		const blOld = await getBacklinks(db, old.id, teamId);
		const blNew = await getBacklinks(db, neu.id, teamId);

		expect(blOld.some((b) => b.id === source.id)).toBe(false);
		expect(blNew.some((b) => b.id === source.id)).toBe(true);
	});

	it('returns an empty list when no document links to it', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Unlinked',
		});

		const backlinks = await getBacklinks(db, target.id, teamId);
		expect(backlinks).toHaveLength(0);
	});

	it('returns the correct title + emoji in the result', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Emoji-Doc',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Emoji-Source',
		});

		// Set the emoji directly
		const { eq } = await import('drizzle-orm');
		const { documents } = await import('#lib/server/db/schema/index.ts');
		await db.update(documents).set({ emoji: '🔥' }).where(eq(documents.id, source.id));

		await updateDocumentLinks(db, source.id, teamId, `/doc/${target.id}`);
		const backlinks = await getBacklinks(db, target.id, teamId);
		const bl = backlinks.find((b) => b.id === source.id);

		expect(bl?.title).toBe('Emoji-Source');
		expect(bl?.emoji).toBe('🔥');
	});
});

// ── A3-H-20: link maintenance lives IN the service (every write surface inherits) ──

describe('backlink index is maintained inside the document service (A3-H-20)', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let collectionId: string;
	let actor: ServiceActor;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('bl-svc-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		actor = { userId, teamId, isSystemAdmin: true, capabilities: new Set() };
		const col = await createCollection(db, { name: 'BL-Svc', teamId, createdById: userId });
		collectionId = col.id;
	});

	it('createDocument records backlinks for links in its initial content — no route call', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Svc-Target',
		});
		// The link is supplied at creation time; the service must index it itself.
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Svc-Source',
			content: docLinkingTo(target.id),
		});

		const backlinks = await getBacklinks(db, target.id, teamId);
		expect(backlinks.some((b) => b.id === source.id)).toBe(true);
	});

	it('saveDocumentContent updates backlinks atomically with the body', async () => {
		const db = getDb();
		const t1 = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Save-T1',
		});
		const t2 = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Save-T2',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Save-Source',
			content: docLinkingTo(t1.id),
		});
		expect((await getBacklinks(db, t1.id, teamId)).some((b) => b.id === source.id)).toBe(true);

		// Re-save pointing at t2 — the index must follow the new body.
		const next = docLinkingTo(t2.id);
		await saveDocumentContent(db, actor, source.id, next, 'See it');

		expect((await getBacklinks(db, t1.id, teamId)).some((b) => b.id === source.id)).toBe(false);
		expect((await getBacklinks(db, t2.id, teamId)).some((b) => b.id === source.id)).toBe(true);
	});

	it('copyDocument records backlinks for the copied body', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Copy-Target',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Copy-Source',
			content: docLinkingTo(target.id),
		});

		const copy = await copyDocument(db, actor, source.id, {});
		expect(copy).not.toBeNull();

		const backlinks = await getBacklinks(db, target.id, teamId);
		// Both the original and the copy now link to the target.
		expect(backlinks.some((b) => b.id === source.id)).toBe(true);
		expect(backlinks.some((b) => b.id === copy!.id)).toBe(true);
	});

	it('duplicateDocument records backlinks for the duplicated body (D-5)', async () => {
		const db = getDb();
		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Dup-Target',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Dup-Source',
			content: docLinkingTo(target.id),
		});

		const copy = await duplicateDocument(db, actor, source.id);
		expect(copy).not.toBeNull();

		// D-5: the shallow duplicate carries the source's link, so its backlink
		// must be indexed too — previously duplicateDocument skipped the index.
		const backlinks = await getBacklinks(db, target.id, teamId);
		expect(backlinks.some((b) => b.id === copy!.id)).toBe(true);
	});
});

// ── P0-1 / P0-2: soft-deleted docs must not leak via backlinks (audit 2026-06-19) ──
// Soft-delete is the trash/retention state (deletedAt IS NOT NULL), NOT visibility:
// a trashed document must neither appear in another doc's backlinks panel (read,
// P0-1) nor be a valid link target when the index is rebuilt (write, P0-2).

describe('soft-deleted documents must not leak through backlinks (P0-1/P0-2)', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('bl-softdel-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'BL-SoftDel', teamId, createdById: userId });
		collectionId = col.id;
	});

	it('does not return soft-deleted source documents in backlinks (P0-1)', async () => {
		const db = getDb();
		const { eq } = await import('drizzle-orm');
		const { documents } = await import('#lib/server/db/schema/index.ts');

		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'SD-Target',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'SD-Source',
		});

		await updateDocumentLinks(db, source.id, teamId, `/doc/${target.id}`);
		// Sanity: while the source is alive, the backlink shows.
		expect((await getBacklinks(db, target.id, teamId)).some((b) => b.id === source.id)).toBe(
			true
		);

		// Move the source to the trash — it must vanish from the panel.
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, source.id));

		const backlinks = await getBacklinks(db, target.id, teamId);
		expect(backlinks.some((b) => b.id === source.id)).toBe(false);
	});

	it('does not create links to soft-deleted target documents (P0-2)', async () => {
		const db = getDb();
		const { eq, and } = await import('drizzle-orm');
		const { documents, documentLinks } = await import('#lib/server/db/schema/index.ts');

		const target = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'SD-DeletedTarget',
		});
		const source = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'SD-LinkingSource',
		});

		// Target is already in the trash before the index is (re)built.
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, target.id));

		await updateDocumentLinks(db, source.id, teamId, `/doc/${target.id}`);

		const rows = await db
			.select({ targetId: documentLinks.targetId })
			.from(documentLinks)
			.where(
				and(eq(documentLinks.sourceId, source.id), eq(documentLinks.targetId, target.id))
			);

		expect(rows).toHaveLength(0);
	});
});
