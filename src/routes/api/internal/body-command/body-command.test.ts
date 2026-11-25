import { describe, it, expect, beforeAll } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST } from './+server';
import { createDocument } from '#lib/server/services/documents.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { setMcpEnabled } from '#lib/server/services/teams.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../../tests/helpers/db';

interface Caller {
	id: string;
	userId: string;
	teamId: string;
	scopes: string[];
	restrictedMode?: boolean;
	publishedOnly?: boolean;
}

function makeEvent(
	body: unknown,
	locals: { db: unknown; user: { id: string; teamId: string } | null; apiKey: Caller | null }
): RequestEvent {
	return {
		locals,
		route: { id: '/api/internal/body-command' },
		request: new Request('http://localhost/api/internal/body-command', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		}),
	} as unknown as RequestEvent;
}

function apiKey(userId: string, teamId: string, scopes: string[], restrictedMode = false): Caller {
	return { id: 'k1', userId, teamId, scopes, restrictedMode };
}

describe('POST /api/internal/body-command — auth deny matrix', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminUserId: string;
	let viewerUserId: string;
	let docId: string;
	let disabledTeamId: string;
	let disabledAdminId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('rpc-' + Date.now(), db);
		teamId = seeded.team.id;
		adminUserId = seeded.user.id;
		await setMcpEnabled(db, teamId, true);
		const col = await createCollection(db, { name: 'RPC', teamId, createdById: adminUserId });
		const doc = await createDocument(db, {
			teamId,
			createdById: adminUserId,
			collectionId: col.id,
			title: 'RPC target',
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
		});
		docId = doc.id;

		const viewer = takeFirst(
			await db
				.insert(users)
				.values({ email: `v-${Date.now()}@e.com`, name: 'V', teamId, isSystemAdmin: false })
				.returning()
		);
		viewerUserId = viewer.id;

		// A second team with MCP left disabled.
		const off = await seedTestTeam('rpc-off-' + Date.now(), db);
		disabledTeamId = off.team.id;
		disabledAdminId = off.user.id;
	});

	function user(id: string, tid: string) {
		return { id, teamId: tid };
	}

	it('401 when no API key is present', async () => {
		const res = await POST(
			makeEvent(
				{ op: 'append', documentId: docId, markdown: 'x' },
				{
					db: getDb(),
					user: user(adminUserId, teamId),
					apiKey: null,
				}
			)
		);
		expect(res.status).toBe(401);
	});

	it('403 when MCP is disabled for the team', async () => {
		const res = await POST(
			makeEvent(
				{ op: 'append', documentId: docId, markdown: 'x' },
				{
					db: getDb(),
					user: user(disabledAdminId, disabledTeamId),
					apiKey: apiKey(disabledAdminId, disabledTeamId, ['read', 'write']),
				}
			)
		);
		expect(res.status).toBe(403);
	});

	it('403 when the API key lacks write scope', async () => {
		const res = await POST(
			makeEvent(
				{ op: 'append', documentId: docId, markdown: 'x' },
				{
					db: getDb(),
					user: user(adminUserId, teamId),
					apiKey: apiKey(adminUserId, teamId, ['read']),
				}
			)
		);
		expect(res.status).toBe(403);
	});

	it('not_found for a non-existent document', async () => {
		const res = await POST(
			makeEvent(
				{ op: 'append', documentId: '00000000-0000-0000-0000-000000000000', markdown: 'x' },
				{
					db: getDb(),
					user: user(adminUserId, teamId),
					apiKey: apiKey(adminUserId, teamId, ['write']),
				}
			)
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 'not_found' });
	});

	it('403 when the key owner lacks the capability (Model A, escalation closure)', async () => {
		// viewer owner has no capabilities → the Port's assertResourceAccess rejects
		// before any CRDT work (so no collaboration server is touched).
		const res = await POST(
			makeEvent(
				{ op: 'append', documentId: docId, markdown: 'x' },
				{
					db: getDb(),
					user: user(viewerUserId, teamId),
					apiKey: apiKey(viewerUserId, teamId, ['write']),
				}
			)
		);
		expect(res.status).toBe(403);
	});

	it('403 for a published-only / folder-share token (never a write surface)', async () => {
		const res = await POST(
			makeEvent(
				{ op: 'append', documentId: docId, markdown: 'x' },
				{
					db: getDb(),
					user: user(adminUserId, teamId),
					apiKey: {
						id: 'k1',
						userId: adminUserId,
						teamId,
						scopes: ['read', 'write'],
						publishedOnly: true,
					},
				}
			)
		);
		expect(res.status).toBe(403);
	});

	it('400 on a malformed command', async () => {
		const res = await POST(
			makeEvent(
				{ op: 'replace', documentId: docId /* content missing */ },
				{
					db: getDb(),
					user: user(adminUserId, teamId),
					apiKey: apiKey(adminUserId, teamId, ['write']),
				}
			)
		);
		expect(res.status).toBe(400);
	});
});
