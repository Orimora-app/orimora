import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { documents, tags, tagPermissions, documentTags } from '#lib/server/db/schema/index.ts';
import { setDocumentTagsByName, listTagNamesByDocument } from './tags';

describe('setDocumentTagsByName (Integration)', () => {
	const { getDb } = useTestTransaction();

	async function seedDoc(seed: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam('tags-set-' + seed, db);
		const [doc] = await db
			.insert(documents)
			.values({ teamId: team.id, createdById: user.id, title: 'Doc ' + seed })
			.returning();
		return { db, team, user, doc: doc! };
	}

	it('creates-or-reuses flat tags, normalized + sorted, and replaces', async () => {
		const { db, team, doc } = await seedDoc('basic');
		let res = await setDocumentTagsByName(db, team.id, doc.id, [
			'Funktion',
			'Methode',
			'Aufsichtsrat',
		]);
		expect(res.tags).toEqual(['aufsichtsrat', 'funktion', 'methode']);
		expect(res.skippedRestricted).toEqual([]);

		// Replace: drop Methode + Aufsichtsrat, add Vorstand.
		res = await setDocumentTagsByName(db, team.id, doc.id, ['Funktion', 'Vorstand']);
		expect(res.tags).toEqual(['funktion', 'vorstand']);
	});

	it('dedupes, lowercases, and drops empty names', async () => {
		const { db, team, doc } = await seedDoc('norm');
		const res = await setDocumentTagsByName(db, team.id, doc.id, [
			'  A ',
			'a',
			'A',
			'',
			'  ',
			'B',
		]);
		expect(res.tags).toEqual(['a', 'b']);
	});

	it('reuses an existing team tag instead of creating a duplicate', async () => {
		const { db, team, doc } = await seedDoc('reuse');
		const [existing] = await db
			.insert(tags)
			.values({ name: 'shared', teamId: team.id })
			.returning();
		await setDocumentTagsByName(db, team.id, doc.id, ['Shared']);
		const allShared = (await db.select().from(tags).where(eq(tags.teamId, team.id))).filter(
			(t) => t.name === 'shared'
		);
		expect(allShared).toHaveLength(1);
		const dt = await db.select().from(documentTags).where(eq(documentTags.documentId, doc.id));
		expect(dt.map((r) => r.tagId)).toContain(existing!.id);
	});

	it('skips an existing restricted tag and never attaches it', async () => {
		const { db, team, user, doc } = await seedDoc('restricted');
		const [restricted] = await db
			.insert(tags)
			.values({ name: 'secret', teamId: team.id })
			.returning();
		await db.insert(tagPermissions).values({
			tagId: restricted!.id,
			teamId: team.id,
			userId: user.id,
			permission: 'read_write',
		});
		const res = await setDocumentTagsByName(db, team.id, doc.id, ['secret', 'public']);
		expect(res.skippedRestricted).toEqual(['secret']);
		expect(res.tags).toEqual(['public']);
		const dt = await db.select().from(documentTags).where(eq(documentTags.documentId, doc.id));
		expect(dt.map((r) => r.tagId)).not.toContain(restricted!.id);
	});

	it('leaves restricted tags already on the document untouched during replace', async () => {
		const { db, team, user, doc } = await seedDoc('restricted-keep');
		const [restricted] = await db
			.insert(tags)
			.values({ name: 'gov', teamId: team.id })
			.returning();
		await db.insert(tagPermissions).values({
			tagId: restricted!.id,
			teamId: team.id,
			userId: user.id,
			permission: 'read_write',
		});
		// Attach the restricted tag directly (as the governed UI path would).
		await db.insert(documentTags).values({ documentId: doc.id, tagId: restricted!.id });

		const res = await setDocumentTagsByName(db, team.id, doc.id, ['plain']);
		// The restricted tag stays ATTACHED in the DB…
		const attached = await db
			.select({ tagId: documentTags.tagId })
			.from(documentTags)
			.where(eq(documentTags.documentId, doc.id));
		expect(attached.map((r) => r.tagId)).toContain(restricted!.id);
		// …but is NOT returned (no restricted-name leak in API responses / round-trip).
		expect(res.tags).toEqual(['plain']);
		const names = (await listTagNamesByDocument(db, team.id, [doc.id])).get(doc.id) ?? [];
		expect(names).toEqual(['plain']);
	});

	it('listTagNamesByDocument returns a per-document map in one query', async () => {
		const { db, team, user, doc } = await seedDoc('batch');
		const [doc2] = await db
			.insert(documents)
			.values({ teamId: team.id, createdById: user.id, title: 'Doc2' })
			.returning();
		await setDocumentTagsByName(db, team.id, doc.id, ['x', 'y']);
		await setDocumentTagsByName(db, team.id, doc2!.id, ['z']);
		const map = await listTagNamesByDocument(db, team.id, [doc.id, doc2!.id]);
		expect((map.get(doc.id) ?? []).sort()).toEqual(['x', 'y']);
		expect(map.get(doc2!.id)).toEqual(['z']);
	});
});
