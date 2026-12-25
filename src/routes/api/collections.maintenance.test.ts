/**
 * collections.maintenance route — take a collection out of the maintenance
 * rating ("no maintenance") and put it back.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { POST as maintenanceRoute } from './collections.maintenance/+server';
import { createCollection, findCollection } from '#lib/server/services/collections.ts';
import { auditEvents, collections, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../tests/helpers/db';
import { createApiRequestEvent } from '../../tests/helpers/mock-api-event';
import type { User } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

describe('collections.maintenance route', () => {
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;

	beforeEach(async () => {
		const seeded = await seedTestTeam('colmaint-' + Date.now(), getDb());
		user = { ...seeded.user, isSystemAdmin: false };
		teamId = seeded.team.id;
	});

	function event(
		body: unknown,
		opts: { capabilities?: Capability[]; as?: User } = {}
	): ReturnType<typeof createApiRequestEvent> {
		return createApiRequestEvent({
			db: getDb(),
			user: opts.as ?? user,
			method: 'POST',
			path: '/collections.maintenance',
			body,
			capabilities: new Set<Capability>(opts.capabilities ?? ['settings.maintenance']),
		});
	}

	async function auditEntries(collectionId: string) {
		return getDb()
			.select({ metadata: auditEvents.metadata, actorId: auditEvents.actorId })
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.action, 'collection.maintenance.change'),
					eq(auditEvents.resourceId, collectionId)
				)
			);
	}

	it('should store the exemption and audit the old and the new value', async () => {
		const col = await createCollection(getDb(), {
			name: 'Notes',
			teamId,
			createdById: user.id,
		});

		const res = await maintenanceRoute(event({ collectionId: col.id, exempt: true }));

		expect(res.status).toBe(HTTP_OK);
		expect((await findCollection(getDb(), col.id, teamId))?.maintenanceExempt).toBe(true);
		const entries = await auditEntries(col.id);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.actorId).toBe(user.id);
		expect(entries[0]?.metadata).toEqual({ previousExempt: false, exempt: true });
	});

	it('should put the collection back into the rating', async () => {
		const col = await createCollection(getDb(), { name: 'Back', teamId, createdById: user.id });
		await maintenanceRoute(event({ collectionId: col.id, exempt: true }));

		const res = await maintenanceRoute(event({ collectionId: col.id, exempt: false }));

		expect(res.status).toBe(HTTP_OK);
		expect((await findCollection(getDb(), col.id, teamId))?.maintenanceExempt).toBe(false);
		expect(await auditEntries(col.id)).toHaveLength(2);
	});

	it('should not audit a request that changes nothing', async () => {
		const col = await createCollection(getDb(), { name: 'Same', teamId, createdById: user.id });

		const res = await maintenanceRoute(event({ collectionId: col.id, exempt: false }));

		expect(res.status).toBe(HTTP_OK);
		expect(await auditEntries(col.id)).toHaveLength(0);
	});

	it('should answer 403 for a member who may edit the collection but not the rules', async () => {
		const col = await createCollection(getDb(), {
			name: 'No cap',
			teamId,
			createdById: user.id,
		});

		const res = await maintenanceRoute(
			event({ collectionId: col.id, exempt: true }, { capabilities: ['collection.create'] })
		);

		expect(res.status).toBe(HTTP_FORBIDDEN);
		expect((await findCollection(getDb(), col.id, teamId))?.maintenanceExempt).toBe(false);
	});

	it('should refuse a member who was excluded from a restricted collection', async () => {
		const col = await createCollection(getDb(), {
			name: 'Closed',
			teamId,
			createdById: user.id,
		});
		await getDb()
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, col.id));
		const other = takeFirst(
			await getDb()
				.insert(users)
				.values({
					email: `colmaint-other-${Date.now()}@example.com`,
					name: 'Other',
					teamId,
				})
				.returning()
		);

		const res = await maintenanceRoute(
			event({ collectionId: col.id, exempt: true }, { as: other })
		);

		expect(res.status).toBe(HTTP_FORBIDDEN);
		expect((await findCollection(getDb(), col.id, teamId))?.maintenanceExempt).toBe(false);
	});

	it('should answer 404 for a collection of another team', async () => {
		const foreign = await seedTestTeam('colmaint-foreign-' + Date.now(), getDb());
		const col = await createCollection(getDb(), {
			name: 'Foreign',
			teamId: foreign.team.id,
			createdById: foreign.user.id,
		});

		const res = await maintenanceRoute(event({ collectionId: col.id, exempt: true }));

		expect(res.status).toBe(HTTP_NOT_FOUND);
		expect((await findCollection(getDb(), col.id, foreign.team.id))?.maintenanceExempt).toBe(
			false
		);
	});

	it('should answer 400 for a body without a boolean', async () => {
		const col = await createCollection(getDb(), { name: 'Bad', teamId, createdById: user.id });

		const res = await maintenanceRoute(event({ collectionId: col.id, exempt: 'yes' }));

		expect(res.status).toBe(HTTP_BAD_REQUEST);
	});
});
