import { describe, it, expect, beforeAll } from 'vitest';
import { searchDocuments } from './search';
import { createDocument, saveDocumentContent } from './documents';
import { createCollection } from './collections';
import { createTag, addTagToDocument } from './tags';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { eq } from 'drizzle-orm';
import { documents, collections, users } from '$lib/server/db/schema';

describe('Search Service (Integration)', () => {
	let teamId: string;
	let userId: string;
	let colAId: string;
	let colBId: string;
	let pubDocId: string;
	let draftDocId: string;
	let taggedDocId: string;
	let germanDocId: string;

	const { getDb } = useTestTransaction();

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('search-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;

		const colA = await createCollection(db, {
			name: 'Search ColA',
			teamId,
			createdById: userId,
		});
		const colB = await createCollection(db, {
			name: 'Search ColB',
			teamId,
			createdById: userId,
		});
		colAId = colA.id;
		colBId = colB.id;

		// Published doc in ColA
		const pub = await createDocument(db, {
			title: 'Searchable Published Doc',
			teamId,
			createdById: userId,
			collectionId: colAId,
		});
		const ownerActor = makeTestActor({ userId, teamId, isSystemAdmin: true });
		await saveDocumentContent(
			db,
			ownerActor,
			pub.id,
			{},
			'This is the published content about dragons'
		);
		await db.update(documents).set({ publishedAt: new Date() }).where(eq(documents.id, pub.id));
		pubDocId = pub.id;

		const draft = await createDocument(db, {
			title: 'Searchable Draft Doc',
			teamId,
			createdById: userId,
			collectionId: colBId,
		});
		await saveDocumentContent(db, ownerActor, draft.id, {}, 'Draft content about unicorns');
		draftDocId = draft.id;

		const tagged = await createDocument(db, {
			title: 'Tagged Searchable Doc',
			teamId,
			createdById: userId,
			collectionId: colAId,
		});
		const tag = await createTag(db, ownerActor, 'search-test-tag');
		await addTagToDocument(db, ownerActor, tagged.id, tag.id);
		await saveDocumentContent(db, ownerActor, tagged.id, {}, 'Content about search tags');
		taggedDocId = tagged.id;

		// German-only document for the bilingual FTS path. The body uses inflected
		// forms whose singular is reachable only via German stemming (and, for the
		// umlaut plural, NOT via pg_trgm/English).
		const german = await createDocument(db, {
			title: 'Bebauungsplan Unterlagen',
			teamId,
			createdById: userId,
			collectionId: colAId,
		});
		await saveDocumentContent(
			db,
			ownerActor,
			german.id,
			{},
			'Die Häuser wurden gebaut und die Verträge vom Aufsichtsrat unterzeichnet.'
		);
		germanDocId = german.id;
	});

	describe('Basis-Suche', () => {
		it('findet Dokument anhand Titel-Keyword', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Searchable Published');
			expect(results.some((r) => r.id === pubDocId)).toBe(true);
		});

		it('gibt leere Liste bei keinem Treffer zurück', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'xyznotexistingword99999');
			expect(results).toHaveLength(0);
		});

		it('gibt keine Ergebnisse aus anderen Teams zurück', async () => {
			const db = getDb();
			const { team: other, user: otherUser } = await seedTestTeam(
				'search-other-' + Date.now(),
				db
			);
			const otherCol = await createCollection(db, {
				name: 'OC',
				teamId: other.id,
				createdById: otherUser.id,
			});
			const otherDoc = await createDocument(db, {
				title: 'Searchable Published Doc',
				teamId: other.id,
				createdById: otherUser.id,
				collectionId: otherCol.id,
			});

			const results = await searchDocuments(db, teamId, 'Searchable Published Doc');
			expect(results.every((r) => r.id !== otherDoc.id)).toBe(true);
		});
	});

	describe('Deutsche Suche (zweisprachige FTS)', () => {
		it('findet ein Dokument per deutschem Stemming (Vertrag → Verträge)', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Vertrag');
			expect(results.some((r) => r.id === germanDocId)).toBe(true);
		});

		it('findet einen deutschen Umlaut-Plural per Singular (Haus → Häuser)', async () => {
			// "Haus" reaches "Häuser" only through the German tsvector — English
			// FTS does not stem German, and the umlaut change keeps the trigram
			// similarity below the fuzzy threshold. So a hit here proves the
			// German vector is active.
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Haus');
			expect(results.some((r) => r.id === germanDocId)).toBe(true);
		});

		it('englische Suche bleibt unverändert (Nicht-Regression)', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'dragons');
			expect(results.some((r) => r.id === pubDocId)).toBe(true);
		});

		it('liefert keine Treffer für ein unsinniges Wort in beiden Sprachen', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'qwertzzz99999');
			expect(results).toHaveLength(0);
		});
	});

	describe('Status-Filter', () => {
		it('filtert auf published wenn status=published', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Searchable', {
				status: 'published',
			});

			expect(results.some((r) => r.id === pubDocId)).toBe(true);
			expect(results.every((r) => r.publishedAt !== null)).toBe(true);
		});

		it('filtert auf draft wenn status=draft', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Searchable', { status: 'draft' });

			expect(results.some((r) => r.id === draftDocId)).toBe(true);
			expect(results.every((r) => r.publishedAt === null)).toBe(true);
		});
	});

	describe('Collection-Filter', () => {
		it('filtert auf Collection A', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Searchable', {
				collectionId: colAId,
			});

			expect(results.every((r) => r.collectionId === colAId)).toBe(true);
			expect(results.some((r) => r.id === draftDocId)).toBe(false); // ColB-Doc ausgeschlossen
		});

		it('filtert auf Collection B', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Searchable', {
				collectionId: colBId,
			});
			expect(results.every((r) => r.collectionId === colBId)).toBe(true);
		});
	});

	describe('Tag-Filter', () => {
		it('findet nur Dokumente mit dem angegebenen Tag', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, '', { tagName: 'search-test-tag' });

			expect(results.some((r) => r.id === taggedDocId)).toBe(true);
			expect(results.every((r) => r.id !== pubDocId || r.id !== draftDocId)).toBe(true);
		});

		it('findet ein Dokument auch über die plurale tagNames-Option', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, '', {
				tagNames: ['search-test-tag'],
			});
			expect(results.some((r) => r.id === taggedDocId)).toBe(true);
		});
	});

	describe('Multi-Tag-AND-Filter', () => {
		// "Users in department A *and* B" — a page must carry every requested tag.
		let docAB: string;
		let docAOnly: string;
		let docBOnly: string;

		beforeAll(async () => {
			const db = getDb();
			const actor = makeTestActor({ userId, teamId, isSystemAdmin: true });
			const tagA = await createTag(db, actor, 'dept-a');
			const tagB = await createTag(db, actor, 'dept-b');

			const both = await createDocument(db, {
				title: 'Director in A and B',
				teamId,
				createdById: userId,
				collectionId: colAId,
			});
			await addTagToDocument(db, actor, both.id, tagA.id);
			await addTagToDocument(db, actor, both.id, tagB.id);
			docAB = both.id;

			const aOnly = await createDocument(db, {
				title: 'Member in A only',
				teamId,
				createdById: userId,
				collectionId: colAId,
			});
			await addTagToDocument(db, actor, aOnly.id, tagA.id);
			docAOnly = aOnly.id;

			const bOnly = await createDocument(db, {
				title: 'Member in B only',
				teamId,
				createdById: userId,
				collectionId: colAId,
			});
			await addTagToDocument(db, actor, bOnly.id, tagB.id);
			docBOnly = bOnly.id;
		});

		it('returns only documents carrying ALL requested tags (AND, not OR)', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, '', {
				tagNames: ['dept-a', 'dept-b'],
			});
			const ids = results.map((r) => r.id);

			expect(ids).toContain(docAB);
			expect(ids).not.toContain(docAOnly);
			expect(ids).not.toContain(docBOnly);
		});

		it('a single tag still matches every document carrying it', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, '', { tagNames: ['dept-a'] });
			const ids = results.map((r) => r.id);

			expect(ids).toContain(docAB);
			expect(ids).toContain(docAOnly);
			expect(ids).not.toContain(docBOnly);
		});

		it('is case-insensitive across the requested tag names', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, '', {
				tagNames: ['DEPT-A', 'Dept-B'],
			});
			expect(results.map((r) => r.id)).toContain(docAB);
		});

		it('merges the singular tagName and plural tagNames into one AND set', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, '', {
				tagName: 'dept-a',
				tagNames: ['dept-b'],
			});
			const ids = results.map((r) => r.id);
			expect(ids).toContain(docAB);
			expect(ids).not.toContain(docAOnly);
			expect(ids).not.toContain(docBOnly);
		});
	});

	describe('Limit', () => {
		it('respektiert das limit-Argument', async () => {
			const db = getDb();
			const results = await searchDocuments(db, teamId, 'Searchable', { limit: 1 });
			expect(results.length).toBeLessThanOrEqual(1);
		});
	});

	describe('Fuzzy (pg_trgm)', () => {
		it('findet Inhalt bei leicht falsch geschriebenem Suchbegriff', async () => {
			const db = getDb();
			const fuzzy = await createDocument(db, {
				title: 'Fuzzy Doc Marker',
				teamId,
				createdById: userId,
				collectionId: colAId,
			});
			await saveDocumentContent(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				fuzzy.id,
				{},
				'Cryptographic signatures and handshakes overview'
			);

			const results = await searchDocuments(db, teamId, 'Cryptograpic');
			expect(results.some((r) => r.id === fuzzy.id)).toBe(true);
		});
	});

	describe('Restricted-collection read gate (A3-H-8)', () => {
		it('hides a restricted-collection doc from an excluded member but not its owner', async () => {
			const db = getDb();
			const excluded = takeFirst(
				await db
					.insert(users)
					.values({
						email: `search-excl-${Date.now()}@example.com`,
						name: 'Excluded',
						teamId,
						isSystemAdmin: false,
					})
					.returning(),
				'seed excluded'
			);

			const restricted = await createCollection(db, {
				name: 'Restricted Search Col',
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restricted.id));

			const secret = await createDocument(db, {
				title: 'SearchableSecretDoc',
				teamId,
				collectionId: restricted.id,
				createdById: userId,
			});

			const asExcluded = await searchDocuments(db, teamId, 'SearchableSecretDoc', {
				access: { userId: excluded.id, teamId, isSystemAdmin: false },
			});
			expect(asExcluded.some((r) => r.id === secret.id)).toBe(false);

			// The owner (createdById) still finds it via the owner-bypass.
			const asOwner = await searchDocuments(db, teamId, 'SearchableSecretDoc', {
				access: { userId, teamId, isSystemAdmin: false },
			});
			expect(asOwner.some((r) => r.id === secret.id)).toBe(true);

			// No access context = internal/system caller: searches everything.
			const unfiltered = await searchDocuments(db, teamId, 'SearchableSecretDoc');
			expect(unfiltered.some((r) => r.id === secret.id)).toBe(true);
		});
	});
});
