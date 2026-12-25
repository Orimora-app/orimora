/**
 * Writes through the public REST API leave an audit event that names the
 * surface and the credential, like the MCP tools do (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, S0-2).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, type User } from '#lib/server/db/schema/index.ts';
import { createApiKey, validateApiKey } from '#lib/server/services/api-keys.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { bootstrapTeamGroups } from '#lib/server/setup/bootstrapSystemGroups.ts';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { createApiRequestEventAsync } from '../../../../tests/helpers/mock-api-event';
import { POST as createDocumentRoute } from './+server';
import { PATCH as patchDocument, DELETE as deleteDocument } from './[id]/+server';
import { POST as restoreDocument } from './[id]/restore/+server';

describe('v1 documents: audit trail of writes', () => {
	const { getDb } = useTestTransaction();
	let admin: User;
	let teamId: string;
	let collectionId: string;
	let docId: string;
	let token: string;
	let keyId: string;

	beforeEach(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('v1-audit-' + Date.now(), db);
		admin = seeded.user;
		teamId = seeded.team.id;
		await bootstrapTeamGroups(db, teamId);
		collectionId = (
			await createCollection(db, { name: 'Audit', teamId, createdById: admin.id })
		).id;
		docId = (
			await createDocument(db, {
				title: 'Audited',
				teamId,
				createdById: admin.id,
				collectionId,
			})
		).id;
		token = (await createApiKey(db, admin.id, teamId, 'Audit key', ['read', 'write'])).token;
		keyId = (await validateApiKey(db, token))!.id; // just minted, so it validates
	}, 30_000);

	const withKey = (method: string, path: string, extra: Record<string, unknown> = {}) =>
		createApiRequestEventAsync({
			db: getDb(),
			user: admin,
			method,
			path,
			authBearer: token,
			...extra,
		});

	async function eventsFor(resourceId: string, action: string) {
		return getDb()
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.teamId, teamId),
					eq(auditEvents.resourceId, resourceId),
					eq(auditEvents.action, action)
				)
			);
	}

	it('should record a create with the API key that made it', async () => {
		const res = await createDocumentRoute(
			await withKey('POST', '/api/v1/documents', {
				body: { title: 'Fresh', collectionId },
			})
		);
		expect(res.status).toBe(201);
		const created = (await res.json()) as { data: { id: string } };

		const events = await eventsFor(created.data.id, 'document.create');
		expect(events).toHaveLength(1);
		expect(events[0]?.actorId).toBe(admin.id);
		expect(events[0]?.metadata).toEqual({
			collectionId,
			published: false,
			authKind: 'api_key',
			apiKeyId: keyId,
			source: 'rest',
		});
	});

	it('should record an update with the changed fields and never the title', async () => {
		const res = await patchDocument(
			await withKey('PATCH', `/api/v1/documents/${docId}`, {
				params: { id: docId },
				body: { title: 'Renamed in secret' },
			})
		);
		expect(res.status).toBe(200);

		const events = await eventsFor(docId, 'document.update');
		expect(events).toHaveLength(1);
		expect(events[0]?.metadata).toEqual({
			changed: ['title'],
			authKind: 'api_key',
			apiKeyId: keyId,
			source: 'rest',
		});
		expect(JSON.stringify(events[0])).not.toContain('Renamed in secret');
	});

	it('should record nothing for an update that changes no field', async () => {
		const res = await patchDocument(
			await withKey('PATCH', `/api/v1/documents/${docId}`, {
				params: { id: docId },
				body: {},
			})
		);
		expect(res.status).toBe(200);

		expect(await eventsFor(docId, 'document.update')).toHaveLength(0);
	});

	it('should record a delete and a restore', async () => {
		const deleted = await deleteDocument(
			await withKey('DELETE', `/api/v1/documents/${docId}`, { params: { id: docId } })
		);
		expect(deleted.status).toBe(200);
		const restored = await restoreDocument(
			await withKey('POST', `/api/v1/documents/${docId}/restore`, { params: { id: docId } })
		);
		expect(restored.status).toBe(200);

		const deletes = await eventsFor(docId, 'document.delete');
		expect(deletes).toHaveLength(1);
		expect(deletes[0]?.severity).toBe('warning');
		expect(deletes[0]?.metadata).toMatchObject({ authKind: 'api_key', source: 'rest' });
		const restores = await eventsFor(docId, 'document.restore');
		expect(restores).toHaveLength(1);
		expect(restores[0]?.metadata).toEqual({
			authKind: 'api_key',
			apiKeyId: keyId,
			source: 'rest',
		});
	});

	it('should record nothing when the write is refused', async () => {
		const readOnly = (await createApiKey(getDb(), admin.id, teamId, 'Read key', ['read']))
			.token;
		const res = await patchDocument(
			await createApiRequestEventAsync({
				db: getDb(),
				user: admin,
				method: 'PATCH',
				path: `/api/v1/documents/${docId}`,
				params: { id: docId },
				body: { title: 'Nope' },
				authBearer: readOnly,
			})
		);
		expect(res.status).toBe(403);

		expect(await eventsFor(docId, 'document.update')).toHaveLength(0);
	});
});
