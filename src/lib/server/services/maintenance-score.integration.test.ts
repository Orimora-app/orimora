import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { getPersonalMaintenanceScore, SCORE_ATTENTION_LIMIT } from './maintenance-score';
import { archiveDocument, createDocument, deleteDocument } from './documents';
import { createCollection } from './collections';
import { collections, documents, teams, users } from '../db/schema';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-12-25T10:00:00Z');
const HORIZON_DAYS = 100;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

describe('getPersonalMaintenanceScore', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeEach(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('score-' + crypto.randomUUID(), db);
		teamId = team.id;
		userId = user.id;
		await db
			.update(teams)
			.set({ maintenanceHorizonDays: HORIZON_DAYS })
			.where(eq(teams.id, teamId));
		const col = await createCollection(db, { name: 'Score', teamId, createdById: userId });
		collectionId = col.id;
	});

	/** A document of `createdById`, last verified `ageDays` ago. */
	async function documentAged(
		ageDays: number,
		opts: { title?: string; createdById?: string; collectionId?: string } = {}
	): Promise<string> {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: opts.createdById ?? userId,
			collectionId: opts.collectionId ?? collectionId,
			title: opts.title ?? `Aged ${ageDays}`,
		});
		await db
			.update(documents)
			.set({ verifiedAt: daysAgo(ageDays) })
			.where(eq(documents.id, created.id));
		return created.id;
	}
	const score = () => getPersonalMaintenanceScore(getDb(), userId, teamId, NOW);
	const admin = () => makeTestActor({ userId, teamId, isSystemAdmin: true });

	it('should have no score and no counts for someone without documents', async () => {
		expect(await score()).toEqual({
			score: null,
			counts: { current: 0, overdue: 0, stale: 0, unrated: 0 },
			attention: [],
		});
	});

	it('should average the values of the rated documents and count them per state', async () => {
		await documentAged(10); // current: 100
		await documentAged(150); // overdue, halfway: 50
		await documentAged(250); // stale: 0

		const result = await score();

		expect(result.score).toBe(50);
		expect(result.counts).toEqual({ current: 1, overdue: 1, stale: 1, unrated: 0 });
	});

	it('should count only documents the person is responsible for', async () => {
		const db = getDb();
		const colleague = takeFirst(
			await db
				.insert(users)
				.values({
					email: `colleague-${crypto.randomUUID()}@example.com`,
					name: 'Co',
					teamId,
				})
				.returning()
		);
		await documentAged(10);
		await documentAged(250, { createdById: colleague.id });

		const result = await score();

		expect(result.score).toBe(100);
		expect(result.counts.stale).toBe(0);
	});

	it('should count documents in exempt collections as not rated and leave them out of the mean', async () => {
		const db = getDb();
		const exempt = await createCollection(db, { name: 'Notes', teamId, createdById: userId });
		await db
			.update(collections)
			.set({ maintenanceExempt: true })
			.where(eq(collections.id, exempt.id));
		const inbox = await createCollection(db, { name: 'Inbox', teamId, createdById: userId });
		await db.update(teams).set({ inboxCollectionId: inbox.id }).where(eq(teams.id, teamId));
		await documentAged(10);
		await documentAged(250, { collectionId: exempt.id });
		await documentAged(250, { collectionId: inbox.id });

		const result = await score();

		expect(result.score).toBe(100);
		expect(result.counts).toEqual({ current: 1, overdue: 0, stale: 0, unrated: 2 });
		expect(result.attention).toEqual([]);
	});

	it('should have no score when every document is exempt', async () => {
		await getDb()
			.update(collections)
			.set({ maintenanceExempt: true })
			.where(eq(collections.id, collectionId));
		await documentAged(250);

		const result = await score();

		expect(result.score).toBeNull();
		expect(result.counts.unrated).toBe(1);
	});

	it('should leave archived documents and documents in the trash out entirely', async () => {
		const db = getDb();
		await documentAged(10);
		await archiveDocument(db, admin(), await documentAged(250, { title: 'Archived' }));
		await deleteDocument(db, admin(), await documentAged(250, { title: 'Trashed' }));

		const result = await score();

		expect(result.score).toBe(100);
		expect(result.counts).toEqual({ current: 1, overdue: 0, stale: 0, unrated: 0 });
	});

	it('should name the documents waiting longest, oldest first, and no current ones', async () => {
		await documentAged(10, { title: 'Fine' });
		await documentAged(150, { title: 'Overdue' });
		await documentAged(300, { title: 'Oldest' });

		const result = await score();

		expect(result.attention.map((doc) => [doc.title, doc.state, doc.ageDays])).toEqual([
			['Oldest', 'stale', 300],
			['Overdue', 'overdue', 150],
		]);
	});

	it('should limit the documents it names', async () => {
		for (let i = 0; i <= SCORE_ATTENTION_LIMIT; i++) await documentAged(200 + i);

		const result = await score();

		expect(result.attention).toHaveLength(SCORE_ATTENTION_LIMIT);
		expect(result.counts.overdue + result.counts.stale).toBe(SCORE_ATTENTION_LIMIT + 1);
	});

	it('should not count documents of another team', async () => {
		const db = getDb();
		const other = await seedTestTeam('score-other-' + crypto.randomUUID(), db);
		await documentAged(250);

		const result = await getPersonalMaintenanceScore(db, userId, other.team.id, NOW);

		expect(result.score).toBeNull();
	});
});
