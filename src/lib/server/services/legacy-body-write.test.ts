import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { documents } from '#lib/server/db/schema/index.ts';
import { persistYState } from '#lib/server/collaboration/body-projection.ts';
import { contentToYState } from '#lib/server/collaboration/collab-load.ts';
import {
	seedTestTeam,
	takeFirst,
	useTestTransaction,
	makeTestActor,
} from '../../../tests/helpers/db';
import { createDocument } from './documents';
import { CollaborativeBodyError, saveDocumentContent } from './legacy-body-write';

const body = (text: string) => ({
	type: 'doc',
	content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('saveDocumentContent, the legacy body writer (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('legacy-write-' + Date.now(), getDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
	});

	const actor = () => makeTestActor({ userId, teamId, isSystemAdmin: true });

	it('should refuse a collaborative document inside the transaction and leave it alone', async () => {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			title: 'Collaborative',
			content: body('live'),
		});
		await persistYState(db, created.id, await contentToYState(body('live')));

		await expect(
			saveDocumentContent(db, actor(), created.id, body('overwrite'), 'overwrite')
		).rejects.toBeInstanceOf(CollaborativeBodyError);

		const row = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		expect(JSON.stringify(row.content)).toContain('live');
		expect(row.revision).toBe(created.revision);
	});

	it('should move no revision when the body is unchanged', async () => {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			title: 'Plain',
			content: body('same'),
		});

		const saved = await saveDocumentContent(db, actor(), created.id, body('same'), 'same');

		expect(saved?.contentChanged).toBe(false);
		const row = takeFirst(
			await db.select().from(documents).where(eq(documents.id, created.id))
		);
		expect(row.revision).toBe(created.revision);
	});

	it('should return null for a document in the trash', async () => {
		const db = getDb();
		const created = await createDocument(db, { teamId, createdById: userId, title: 'Trashed' });
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, created.id));

		expect(await saveDocumentContent(db, actor(), created.id, body('x'), 'x')).toBeNull();
	});
});
