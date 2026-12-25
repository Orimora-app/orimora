import { userIdentityRepository } from '../repositories/userIdentityRepository';
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import {
	documents,
	comments,
	documentUpdates,
	documentUpdateAuthors,
	documentCheckpoints,
	documentReviews,
} from '#lib/server/db/schema/index.ts';
import { logAuditEvent } from './audit';
import { collectUserExport, buildUserExportZip } from './user-export';

describe('user-export service (E1.5)', () => {
	const { getDb } = useTestTransaction();

	async function seedUserWithContent(suffix: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam('export-' + suffix, db);
		const [doc] = await db
			.insert(documents)
			.values({ teamId: team.id, createdById: user.id, title: 'My Doc', content: null })
			.returning();
		await db.insert(comments).values({
			documentId: doc!.id,
			teamId: team.id,
			createdById: user.id,
			content: 'my comment',
		});
		await logAuditEvent(db, {
			teamId: team.id,
			actorId: user.id,
			action: 'document.update',
			resourceType: 'document',
			resourceId: doc!.id,
		});
		return { db, team, user, doc: doc! };
	}

	it('collects only the requesting user’s own data', async () => {
		const { db, team, user } = await seedUserWithContent('self');

		// A second user in the SAME team with their own doc + comment.
		const { user: other } = await seedTestTeam('export-other', db);
		const [otherDoc] = await db
			.insert(documents)
			.values({ teamId: team.id, createdById: other.id, title: 'Other Doc', content: null })
			.returning();
		await db.insert(comments).values({
			documentId: otherDoc!.id,
			teamId: team.id,
			createdById: other.id,
			content: 'other comment',
		});

		const exp = await collectUserExport(db, user.id);
		expect(exp.profile?.id).toBe(user.id);
		expect(exp.documents).toHaveLength(1);
		expect(exp.documents[0]!.title).toBe('My Doc');
		expect(exp.comments).toHaveLength(1);
		expect(exp.comments[0]!.content).toBe('my comment');
		expect(exp.auditEvents).toHaveLength(1);
		// Nothing from the other user must appear.
		const blob = JSON.stringify(exp);
		expect(blob).not.toContain('Other Doc');
		expect(blob).not.toContain('other comment');
	});

	it('omits secret token columns from the profile', async () => {
		const { db, user } = await seedUserWithContent('secrets');
		const exp = await collectUserExport(db, user.id);
		const keys = Object.keys(exp.profile ?? {});
		expect(keys).not.toContain('emailChangeNewToken');
		expect(keys).not.toContain('emailChangeOldToken');
		expect(keys).not.toContain('accountDeletionToken');
		expect(keys).toContain('email');
		expect(keys).toContain('preferences');
	});

	it('builds a ZIP containing the expected JSON entries', async () => {
		const { db, user } = await seedUserWithContent('zip');
		const bytes = await buildUserExportZip(db, user.id);
		const zip = await JSZip.loadAsync(bytes);
		for (const name of [
			'README.txt',
			'profile.json',
			'documents.json',
			'comments.json',
			'audit_events.json',
			'attachments.json',
			'document_history.json',
			'checkpoints.json',
			'document_reviews.json',
		]) {
			expect(zip.file(name), `missing ${name}`).not.toBeNull();
		}
		const docs = JSON.parse(await zip.file('documents.json')!.async('string'));
		expect(docs).toHaveLength(1);
	});

	it('should include the links to external sign-in providers', async () => {
		const { db, user } = await seedUserWithContent('identities');
		await userIdentityRepository.link(db, {
			userId: user.id,
			issuerKey: `test:export-${user.id}`,
			subject: 'provider-subject',
			emailAtLink: user.email,
		});

		const zip = await JSZip.loadAsync(await buildUserExportZip(db, user.id));
		const identities = JSON.parse(await zip.file('sign_in_identities.json')!.async('string'));

		expect(identities).toHaveLength(1);
		expect(identities[0]).toMatchObject({
			provider: `test:export-${user.id}`,
			subject: 'provider-subject',
			emailAtLink: user.email,
		});
	});

	it('includes the user’s history contributions + checkpoints, not other users’ (T-C-9)', async () => {
		const { db, team, user, doc } = await seedUserWithContent('history');
		// The user's own authored update + checkpoint.
		await db.insert(documentUpdates).values({
			documentId: doc.id,
			teamId: team.id,
			authorUserId: user.id,
			origin: 'editor',
			update: Buffer.from([1, 2, 3]),
		});
		await db.insert(documentCheckpoints).values({
			documentId: doc.id,
			teamId: team.id,
			createdById: user.id,
			label: 'My checkpoint',
			atSeq: 1,
		});
		// Another user's update on the same doc must NOT appear.
		const { user: other } = await seedTestTeam('export-history-other', db);
		await db.insert(documentReviews).values([
			{
				documentId: doc.id,
				teamId: team.id,
				reviewerUserId: user.id,
				contentHash: 'mine',
				bodyVersion: 1,
			},
			{
				documentId: doc.id,
				teamId: team.id,
				reviewerUserId: other.id,
				contentHash: 'theirs',
				bodyVersion: 1,
			},
		]);
		await db.insert(documentUpdates).values({
			documentId: doc.id,
			teamId: team.id,
			authorUserId: other.id,
			origin: 'editor',
			update: Buffer.from([9, 9, 9]),
		});

		// A save window the user typed in, credited to the other user as last author.
		const shared = takeFirst(
			await db
				.insert(documentUpdates)
				.values({
					documentId: doc.id,
					teamId: team.id,
					authorUserId: other.id,
					origin: 'editor',
					update: Buffer.from([7, 7, 7]),
				})
				.returning({ id: documentUpdates.id, seq: documentUpdates.seq })
		);
		await db.insert(documentUpdateAuthors).values([
			{ updateId: shared.id, userId: other.id },
			{ updateId: shared.id, userId: user.id },
		]);

		const exp = await collectUserExport(db, user.id);
		// The user's own update and the shared one; the other user's alone is excluded.
		expect(exp.documentHistory).toHaveLength(2);
		expect(exp.documentHistory.map((h) => h.seq)).toContain(shared.seq);
		expect(exp.documentHistory[0]!.documentId).toBe(doc.id);
		expect(exp.checkpoints).toHaveLength(1);
		expect(exp.checkpoints[0]!.label).toBe('My checkpoint');
		expect(exp.documentReviews.map((r) => r.contentHash)).toEqual(['mine']);
		// The raw Yjs binary (`update` bytea) is deliberately NOT exported.
		expect(Object.keys(exp.documentHistory[0]!)).not.toContain('update');
	});
});
