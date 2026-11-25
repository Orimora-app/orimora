import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { findUnloadableDocuments } from './collab-load-check';
import { loadCollabInitialState } from './collab-load';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents } from '../db/schema';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

const BROKEN = { type: 'doc', content: [{ type: 'node_the_schema_never_had' }] };

function body(text: string): Record<string, unknown> {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

describe('findUnloadableDocuments', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`load-check-${Date.now()}`, db);
		teamId = team.id;
		userId = user.id;
		collectionId = (await createCollection(db, { name: 'Check', teamId, createdById: userId }))
			.id;
	});

	/** A document with a valid body, or with `override` written straight into the column. */
	async function doc(title: string, override?: Record<string, unknown> | null) {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title,
			content: body(title),
		});
		if (override !== undefined) {
			await db
				.update(documents)
				.set({ content: override })
				.where(eq(documents.id, created.id));
		}
		return created;
	}

	it('should report the documents whose body the editor could not open, and only those', async () => {
		const db = getDb();
		const broken = await doc('Broken', BROKEN);
		await doc('Fine');
		await doc('Empty', null);
		const trashed = await doc('Trashed and broken', BROKEN);
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, trashed.id));
		// Already opened once: it has a Yjs state, so the column is no longer converted.
		const opened = await doc('Opened');
		await loadCollabInitialState(db, opened.id);
		await db.update(documents).set({ content: BROKEN }).where(eq(documents.id, opened.id));

		const report = await findUnloadableDocuments(db, teamId);

		expect(report.unloadable.map((entry) => entry.id)).toEqual([broken.id]);
		expect(report.unloadable[0]).toMatchObject({
			title: 'Broken',
			reason: expect.stringContaining('node_the_schema_never_had'),
		});
		// Checked: the documents that would be converted on their next open.
		expect(report.checked).toBe(2);
		expect(report.truncated).toBe(false);
	});

	it('should not look at another team’s documents', async () => {
		const db = getDb();
		await doc('Broken here', BROKEN);
		const other = await seedTestTeam(`load-check-other-${Date.now()}`, db);

		const report = await findUnloadableDocuments(db, other.team.id);

		expect(report).toEqual({ checked: 0, unloadable: [], truncated: false });
	});

	it('should cap the list and say so', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam(`load-check-cap-${Date.now()}`, db);
		const col = await createCollection(db, {
			name: 'Cap',
			teamId: team.id,
			createdById: user.id,
		});
		for (const title of ['One', 'Two', 'Three']) {
			const created = await createDocument(db, {
				teamId: team.id,
				createdById: user.id,
				collectionId: col.id,
				title,
				content: body(title),
			});
			await db.update(documents).set({ content: BROKEN }).where(eq(documents.id, created.id));
		}

		const report = await findUnloadableDocuments(db, team.id, { maxListed: 2 });

		expect(report.checked).toBe(3);
		expect(report.unloadable).toHaveLength(2);
		expect(report.truncated).toBe(true);
	});
});
