/**
 * An API key acts as its owner: a key with every scope and no collection limits
 * ("full access") still reaches only what its owner may reach. A team member
 * who was not given a restricted collection cannot read, list, change or add
 * documents there through a key they minted themselves (A3-H-14, L-4).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { collections, users, type User } from '#lib/server/db/schema/index.ts';
import { canReadAttachment } from '#lib/server/services/access-control.ts';
import { createApiKey, validateApiKey } from '#lib/server/services/api-keys.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { ensureGroupMembership } from '#lib/server/services/system-group-membership.ts';
import { bootstrapTeamGroups } from '#lib/server/setup/bootstrapSystemGroups.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../../tests/helpers/db';
import { createApiRequestEventAsync } from '../../../../tests/helpers/mock-api-event';
import { GET as listCollectionsRoute } from '../collections/+server';
import { GET as getCollectionRoute } from '../collections/[id]/+server';
import { GET as exportCollection } from '../collections.export/+server';
import { GET as listWebhooksRoute } from '../webhooks/+server';
import { GET as listDocuments, POST as createDocumentRoute } from './+server';
import {
	GET as getDocument,
	PATCH as patchDocument,
	DELETE as deleteDocument,
} from './[id]/+server';

const SECRET_IMAGE = (teamId: string) => `/uploads/attachments/${teamId}/secret.png`;

describe('v1 documents: a full-access key of a member without access to a restricted collection', () => {
	const { getDb } = useTestTransaction();
	let member: User;
	let teamId: string;
	let token: string;
	let openDocId: string;
	let restrictedId: string;
	let secretId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user: admin } = await seedTestTeam('owner-access-' + Date.now(), db);
		teamId = team.id;
		await bootstrapTeamGroups(db, team.id);
		member = takeFirst(
			await db
				.insert(users)
				.values({
					email: `member-${Date.now()}@example.com`,
					name: 'Member',
					teamId: team.id,
					isSystemAdmin: false,
				})
				.returning()
		);
		await ensureGroupMembership(db, {
			teamId: team.id,
			userId: member.id,
			defaultGroup: 'Editors',
		});

		const open = await createCollection(db, {
			name: 'Open',
			teamId: team.id,
			createdById: admin.id,
		});
		openDocId = (
			await createDocument(db, {
				title: 'Open doc',
				teamId: team.id,
				createdById: admin.id,
				collectionId: open.id,
			})
		).id;
		const restricted = await createCollection(db, {
			name: 'Restricted',
			teamId: team.id,
			createdById: admin.id,
		});
		restrictedId = restricted.id;
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedId));
		secretId = (
			await createDocument(db, {
				title: 'Secret doc',
				teamId: team.id,
				createdById: admin.id,
				collectionId: restrictedId,
				content: {
					type: 'doc',
					content: [
						{
							type: 'paragraph',
							content: [{ type: 'text', text: 'Confidential text' }],
						},
						{ type: 'image', attrs: { src: SECRET_IMAGE(team.id) } },
					],
				},
			})
		).id;

		// Every scope, no collection limits: the broadest key the member can mint.
		token = (
			await createApiKey(db, member.id, team.id, 'Full access', ['read', 'write', 'admin'])
		).token;
	}, 30_000);

	const call = (method: string, path: string, extra: Record<string, unknown> = {}) =>
		createApiRequestEventAsync({
			db: getDb(),
			user: member,
			method,
			path,
			authBearer: token,
			...extra,
		});

	/** A handler either answers or throws SvelteKit's `error()`; both carry a status. */
	async function statusOf(run: () => Promise<Response> | Response): Promise<number> {
		try {
			return (await run()).status;
		} catch (err) {
			return (err as { status?: number }).status ?? 500;
		}
	}

	it('should still read what the member may read', async () => {
		const res = await getDocument(
			await call('GET', `/api/v1/documents/${openDocId}`, { params: { id: openDocId } })
		);

		expect(res.status).toBe(200);
	});

	it('should report when the document was verified and its maintenance state', async () => {
		const res = await getDocument(
			await call('GET', `/api/v1/documents/${openDocId}`, { params: { id: openDocId } })
		);
		const { data } = (await res.json()) as {
			data: { verifiedAt: string; health: { state: string; value: number | null } };
		};

		expect(Number.isNaN(Date.parse(data.verifiedAt))).toBe(false);
		expect(data.health).toEqual({ state: 'current', value: 100 });
	});

	it('should not list documents of the restricted collection', async () => {
		const all = await listDocuments(
			await call('GET', '/api/v1/documents', { searchParams: { limit: '100' } })
		);
		const ids = ((await all.json()) as { data: Array<{ id: string }> }).data.map((d) => d.id);

		expect(ids).toContain(openDocId);
		expect(ids).not.toContain(secretId);
	});

	it('should not list them when asked for that collection by id', async () => {
		const event = await call('GET', '/api/v1/documents', {
			searchParams: { collectionId: restrictedId, limit: '100' },
		});
		let ids: string[] = [];
		const status = await statusOf(async () => {
			const res = await listDocuments(event);
			if (res.ok) {
				ids = ((await res.clone().json()) as { data: Array<{ id: string }> }).data.map(
					(d) => d.id
				);
			}
			return res;
		});

		expect(ids).not.toContain(secretId);
		expect([200, 403, 404]).toContain(status);
	});

	it('should not read a document of the restricted collection', async () => {
		const event = await call('GET', `/api/v1/documents/${secretId}`, {
			params: { id: secretId },
		});

		expect([403, 404]).toContain(await statusOf(() => getDocument(event)));
	});

	it('should not change it', async () => {
		const event = await call('PATCH', `/api/v1/documents/${secretId}`, {
			params: { id: secretId },
			body: { title: 'Taken over' },
		});

		expect([403, 404]).toContain(await statusOf(() => patchDocument(event)));
	});

	it('should not delete it', async () => {
		const event = await call('DELETE', `/api/v1/documents/${secretId}`, {
			params: { id: secretId },
		});

		expect([403, 404]).toContain(await statusOf(() => deleteDocument(event)));
	});

	it('should not hand out its text through the Markdown list', async () => {
		const res = await listDocuments(
			await call('GET', '/api/v1/documents', {
				searchParams: { format: 'markdown', limit: '100' },
			})
		);

		expect(await res.text()).not.toContain('Confidential text');
	});

	it('should not hand it out through the incremental list either', async () => {
		const res = await listDocuments(
			await call('GET', '/api/v1/documents', {
				searchParams: { format: 'markdown', updatedSince: '2000-01-01T00:00:00Z' },
			})
		);

		expect(await res.text()).not.toContain('Confidential text');
	});

	it('should not change its body', async () => {
		const event = await call('PATCH', `/api/v1/documents/${secretId}`, {
			params: { id: secretId },
			body: { text: 'Overwritten' },
		});

		expect([403, 404]).toContain(await statusOf(() => patchDocument(event)));
	});

	it('should not export the restricted collection', async () => {
		const event = await call('GET', '/api/v1/collections.export', {
			searchParams: { id: restrictedId, format: 'zip' },
		});

		expect([403, 404]).toContain(await statusOf(() => exportCollection(event)));
	});

	it('should not read an image that only a restricted document uses', async () => {
		const apiKey = await validateApiKey(getDb(), token);

		const readable = await canReadAttachment(
			getDb(),
			{ user: { userId: member.id, teamId, isSystemAdmin: false }, apiKey },
			{ teamId, urlPath: SECRET_IMAGE(teamId), ownerDoc: null }
		);

		expect(readable).toBe(false);
	});

	it('should not list the restricted collection', async () => {
		const res = await listCollectionsRoute(await call('GET', '/api/v1/collections'));
		const ids = ((await res.json()) as { data: Array<{ id: string }> }).data.map((c) => c.id);

		expect(ids.length).toBeGreaterThan(0);
		expect(ids).not.toContain(restrictedId);
	});

	it('should not show the restricted collection by id', async () => {
		const event = await call('GET', `/api/v1/collections/${restrictedId}`, {
			params: { id: restrictedId },
		});

		expect([403, 404]).toContain(await statusOf(() => getCollectionRoute(event)));
	});

	it("should not list the team's webhooks without the right to manage them", async () => {
		const event = await call('GET', '/api/v1/webhooks');

		expect(await statusOf(() => listWebhooksRoute(event))).toBe(403);
	});

	it('should not add a document to the restricted collection', async () => {
		const event = await call('POST', '/api/v1/documents', {
			body: { title: 'Planted', collectionId: restrictedId },
		});

		expect([403, 404]).toContain(await statusOf(() => createDocumentRoute(event)));
	});
});
