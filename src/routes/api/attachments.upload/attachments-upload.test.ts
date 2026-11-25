import { describe, it, expect, beforeAll } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST } from './+server';
import { createDocument } from '#lib/server/services/documents.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { users } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

interface Key {
	id: string;
	userId: string;
	teamId: string;
	scopes: string[];
	restrictedMode?: boolean;
	publishedOnly?: boolean;
}

function makeEvent(
	form: FormData,
	locals: {
		db: unknown;
		user: { id: string; teamId: string; isSystemAdmin?: boolean } | null;
		apiKey: Key | null;
		capabilities?: Set<Capability>;
	}
): RequestEvent {
	return {
		locals: { capabilities: new Set<Capability>(), ...locals },
		route: { id: '/api/attachments.upload' },
		request: new Request('http://localhost/api/attachments.upload', {
			method: 'POST',
			body: form,
		}),
	} as unknown as RequestEvent;
}

function uploadForm(documentId?: string): FormData {
	const fd = new FormData();
	fd.append('file', new File([new Uint8Array([1, 2, 3, 4])], 'x.png', { type: 'image/png' }));
	if (documentId) fd.append('documentId', documentId);
	return fd;
}

describe('POST /api/attachments.upload — authorization', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminUserId: string;
	let viewerUserId: string;
	let docId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('att-' + Date.now(), db);
		teamId = seeded.team.id;
		adminUserId = seeded.user.id;
		const col = await createCollection(db, { name: 'Att', teamId, createdById: adminUserId });
		const doc = await createDocument(db, {
			teamId,
			createdById: adminUserId,
			collectionId: col.id,
			title: 'Attach target',
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
		});
		docId = doc.id;
		const viewer = takeFirst(
			await db
				.insert(users)
				.values({
					email: `vw-${Date.now()}@e.com`,
					name: 'VW',
					teamId,
					isSystemAdmin: false,
				})
				.returning()
		);
		viewerUserId = viewer.id;
	});

	function key(userId: string, scopes: string[]): Key {
		return { id: 'k1', userId, teamId, scopes };
	}

	it('403 when an API key lacks write scope', async () => {
		const res = await POST(
			makeEvent(uploadForm(docId), {
				db: getDb(),
				user: { id: adminUserId, teamId },
				apiKey: key(adminUserId, ['read']),
			})
		);
		expect(res.status).toBe(403);
	});

	it('403 when a cookie viewer lacks document.create on the target', async () => {
		// Empty capability set → assertResourceAccess rejects with NO_CAPABILITY.
		const res = await POST(
			makeEvent(uploadForm(docId), {
				db: getDb(),
				user: { id: viewerUserId, teamId, isSystemAdmin: false },
				apiKey: null,
				capabilities: new Set<Capability>(),
			})
		);
		expect(res.status).toBe(403);
	});

	it('404 for a document outside the team (no enumeration)', async () => {
		const res = await POST(
			makeEvent(uploadForm('00000000-0000-0000-0000-000000000000'), {
				db: getDb(),
				user: { id: adminUserId, teamId },
				apiKey: key(adminUserId, ['write']),
			})
		);
		expect(res.status).toBe(404);
	});
});
