import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	getDocumentMaintenance,
	recordDocumentReview,
	REPEATED_CONFIRMATIONS,
	getDocumentHealth,
} from './document-maintenance';
import { archiveDocument, createDocument, deleteDocument } from './documents';
import { createCollection } from './collections';
import { collections, documents, teams } from '../db/schema';
import { MAINTENANCE_HORIZON_DEFAULT_DAYS } from '#lib/maintenance-state.ts';
import { seedTestTeam, useTestTransaction, makeTestActor } from '../../../tests/helpers/db';

const DAY_MS = 86_400_000;
const START = new Date('2026-06-01T08:00:00Z');

describe('getDocumentMaintenance', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let userName: string;
	let collectionId: string;
	let documentId: string;

	beforeEach(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('maintview-' + crypto.randomUUID(), db);
		teamId = team.id;
		userId = user.id;
		userName = user.name;
		const col = await createCollection(db, { name: 'View', teamId, createdById: userId });
		collectionId = col.id;
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Travel policy',
		});
		documentId = created.id;
	});

	const view = () => getDocumentMaintenance(getDb(), documentId, teamId);
	const confirm = (at: Date) =>
		recordDocumentReview(getDb(), { documentId, teamId, reviewerUserId: userId, at });
	const admin = () => makeTestActor({ userId, teamId, isSystemAdmin: true });

	it('should describe a new document as rated, unchanged and never confirmed', async () => {
		expect(await view()).toMatchObject({
			horizonDays: MAINTENANCE_HORIZON_DEFAULT_DAYS,
			exempt: false,
			changedSinceVerified: false,
			lastReview: null,
			repeatedConfirmations: false,
		});
	});

	it('should use the horizon the team has set', async () => {
		await getDb().update(teams).set({ maintenanceHorizonDays: 90 }).where(eq(teams.id, teamId));

		expect((await view())?.horizonDays).toBe(90);
	});

	it('should name the latest confirmation and who gave it', async () => {
		await confirm(START);
		await confirm(new Date(START.getTime() + DAY_MS));

		const result = await view();

		expect(result?.verifiedAt).toEqual(new Date(START.getTime() + DAY_MS));
		expect(result?.lastReview).toEqual({
			reviewedAt: new Date(START.getTime() + DAY_MS),
			reviewerName: userName,
		});
	});

	it('should point out confirmations in a row on an unchanged body, not fewer', async () => {
		for (let i = 0; i < REPEATED_CONFIRMATIONS - 1; i++) {
			await confirm(new Date(START.getTime() + i * DAY_MS));
		}
		const before = await view();
		await confirm(new Date(START.getTime() + REPEATED_CONFIRMATIONS * DAY_MS));

		expect(before?.repeatedConfirmations).toBe(false);
		expect((await view())?.repeatedConfirmations).toBe(true);
	});

	it('should not point out confirmations when the body changed in between', async () => {
		const db = getDb();
		await confirm(START);
		await confirm(new Date(START.getTime() + DAY_MS));
		await db
			.update(documents)
			.set({ content: { type: 'doc', content: [{ type: 'paragraph' }] } })
			.where(eq(documents.id, documentId));
		await confirm(new Date(START.getTime() + 2 * DAY_MS));

		expect((await view())?.repeatedConfirmations).toBe(false);
	});

	it('should report a change that did not verify, until the next confirmation', async () => {
		const db = getDb();
		await db
			.update(documents)
			.set({ unverifiedChangeAt: START })
			.where(eq(documents.id, documentId));
		const changed = await view();
		await confirm(new Date(START.getTime() + DAY_MS));

		expect(changed?.changedSinceVerified).toBe(true);
		expect((await view())?.changedSinceVerified).toBe(false);
	});

	it('should not rate an archived document', async () => {
		await archiveDocument(getDb(), admin(), documentId);

		expect((await view())?.exempt).toBe(true);
	});

	it('should not rate a document in a collection marked as exempt', async () => {
		await getDb()
			.update(collections)
			.set({ maintenanceExempt: true })
			.where(eq(collections.id, collectionId));

		expect((await view())?.exempt).toBe(true);
	});

	it('should not rate documents in the inbox or journal of the team', async () => {
		const db = getDb();
		await db.update(teams).set({ inboxCollectionId: collectionId }).where(eq(teams.id, teamId));
		const inInbox = await view();
		await db
			.update(teams)
			.set({ inboxCollectionId: null, journalCollectionId: collectionId })
			.where(eq(teams.id, teamId));

		expect(inInbox?.exempt).toBe(true);
		expect((await view())?.exempt).toBe(true);
	});

	it('should return nothing for a document in the trash or of another team', async () => {
		const db = getDb();
		const other = await seedTestTeam('maintview-other-' + crypto.randomUUID(), db);
		const foreign = await getDocumentMaintenance(db, documentId, other.team.id);
		await deleteDocument(db, admin(), documentId);

		expect(foreign).toBeNull();
		expect(await view()).toBeNull();
	});

	describe('getDocumentHealth', () => {
		const HORIZON = MAINTENANCE_HORIZON_DEFAULT_DAYS;
		const verifiedDaysAgo = (now: Date, days: number) =>
			getDb()
				.update(documents)
				.set({ verifiedAt: new Date(now.getTime() - days * DAY_MS) })
				.where(eq(documents.id, documentId));
		const health = (now: Date) => getDocumentHealth(getDb(), documentId, teamId, now);

		it('should report the state and value for the horizon of the team', async () => {
			await verifiedDaysAgo(START, HORIZON * 1.5);

			const result = await health(START);

			expect(result?.health).toEqual({ state: 'overdue', value: 50 });
			expect(result?.verifiedAt.getTime()).toBe(START.getTime() - HORIZON * 1.5 * DAY_MS);
		});

		it('should report a document of an exempt collection as unrated without a value', async () => {
			await verifiedDaysAgo(START, HORIZON * 3);
			await getDb()
				.update(collections)
				.set({ maintenanceExempt: true })
				.where(eq(collections.id, collectionId));

			expect((await health(START))?.health).toEqual({ state: 'unrated', value: null });
		});

		it('should return nothing for a document in the trash or of another team', async () => {
			const other = await seedTestTeam('health-other-' + crypto.randomUUID(), getDb());
			const foreign = await getDocumentHealth(getDb(), documentId, other.team.id, START);
			await deleteDocument(getDb(), admin(), documentId);

			expect(foreign).toBeNull();
			expect(await health(START)).toBeNull();
		});
	});
});
