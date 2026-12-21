import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { collections, documents, documentViews, users } from '#lib/server/db/schema/index.ts';
import { createDocument } from './documents';
import { trackDocumentView } from './views';
import { HOME_PATH, resolveStartPath, type StartPageUser } from './start-page';

describe('resolveStartPath', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let memberId: string;
	let openCollectionId: string;
	let restrictedCollectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('start-page-' + Date.now(), db);
		teamId = seeded.team.id;
		ownerId = seeded.user.id;
		memberId = takeFirst(
			await db
				.insert(users)
				.values({ email: `start-member-${Date.now()}@x.com`, name: 'Member', teamId })
				.returning(),
			'start-page:member'
		).id;
		openCollectionId = takeFirst(
			await db
				.insert(collections)
				.values({ name: 'Open', teamId, createdById: ownerId })
				.returning(),
			'start-page:open-collection'
		).id;
		restrictedCollectionId = takeFirst(
			await db
				.insert(collections)
				.values({ name: 'Restricted', teamId, createdById: ownerId, isRestricted: true })
				.returning(),
			'start-page:restricted-collection'
		).id;
	});

	// The seeded rows live for the whole file, so each test starts without views.
	beforeEach(async () => {
		await getDb().delete(documentViews).where(eq(documentViews.userId, memberId));
	});

	const member = (preferences: unknown): StartPageUser => ({
		id: memberId,
		teamId,
		isSystemAdmin: false,
		preferences,
	});

	async function newDoc(title: string, collectionId: string): Promise<string> {
		const doc = await createDocument(getDb(), {
			title,
			teamId,
			collectionId,
			createdById: ownerId,
		});
		return doc.id;
	}

	/** Records a view at a fixed time so the order does not depend on the clock. */
	async function viewedAt(documentId: string, minutesAgo: number): Promise<void> {
		const db = getDb();
		await trackDocumentView(db, memberId, documentId, teamId);
		await db
			.update(documentViews)
			.set({ viewedAt: new Date(Date.now() - minutesAgo * 60_000) })
			.where(eq(documentViews.documentId, documentId));
	}

	it('should open the home page when the preference is off', async () => {
		await viewedAt(await newDoc('Viewed', openCollectionId), 1);

		expect(await resolveStartPath(getDb(), member({}))).toBe(HOME_PATH);
		expect(await resolveStartPath(getDb(), member({ resumeLastDocument: false }))).toBe(
			HOME_PATH
		);
	});

	it('should open the home page when nothing was viewed yet', async () => {
		expect(await resolveStartPath(getDb(), member({ resumeLastDocument: true }))).toBe(
			HOME_PATH
		);
	});

	it('should open the most recently viewed document', async () => {
		const older = await newDoc('Older', openCollectionId);
		const newer = await newDoc('Newer', openCollectionId);
		await viewedAt(older, 10);
		await viewedAt(newer, 2);

		expect(await resolveStartPath(getDb(), member({ resumeLastDocument: true }))).toBe(
			`/doc/${newer}`
		);
	});

	it('should skip a trashed document and fall back to the one before', async () => {
		const kept = await newDoc('Kept', openCollectionId);
		const trashed = await newDoc('Trashed', openCollectionId);
		await viewedAt(kept, 10);
		await viewedAt(trashed, 2);
		await getDb()
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, trashed));

		expect(await resolveStartPath(getDb(), member({ resumeLastDocument: true }))).toBe(
			`/doc/${kept}`
		);
	});

	it('should not open a document the user may no longer read', async () => {
		const secret = await newDoc('Secret', restrictedCollectionId);
		await viewedAt(secret, 1);

		expect(await resolveStartPath(getDb(), member({ resumeLastDocument: true }))).toBe(
			HOME_PATH
		);
	});

	it('should open the home page for a user without a team', async () => {
		const user: StartPageUser = {
			id: memberId,
			teamId: null,
			preferences: { resumeLastDocument: true },
		};

		expect(await resolveStartPath(getDb(), user)).toBe(HOME_PATH);
	});
});
