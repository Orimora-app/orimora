import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { documents, comments } from '$lib/server/db/schema';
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
		]) {
			expect(zip.file(name), `missing ${name}`).not.toBeNull();
		}
		const docs = JSON.parse(await zip.file('documents.json')!.async('string'));
		expect(docs).toHaveLength(1);
	});
});
