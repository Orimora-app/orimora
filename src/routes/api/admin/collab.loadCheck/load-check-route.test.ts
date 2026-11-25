/**
 * POST /api/admin/collab.loadCheck — who may run the check, and what it returns.
 * Runs against the real schema.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { POST } from './+server';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

describe('POST /api/admin/collab.loadCheck', () => {
	const { getDb } = useTestTransaction();

	async function seed() {
		const db = getDb();
		const { team, user } = await seedTestTeam(`load-check-route-${Date.now()}`, db);
		const col = await createCollection(db, {
			name: 'Route',
			teamId: team.id,
			createdById: user.id,
		});
		const created = await createDocument(db, {
			teamId: team.id,
			createdById: user.id,
			collectionId: col.id,
			title: 'Broken',
			content: { type: 'doc', content: [{ type: 'paragraph' }] },
		});
		await db
			.update(documents)
			.set({ content: { type: 'doc', content: [{ type: 'node_the_schema_never_had' }] } })
			.where(eq(documents.id, created.id));
		return { db, team, user, documentId: created.id };
	}

	function call(ctx: Awaited<ReturnType<typeof seed>>, capabilities: Capability[]) {
		return POST({
			locals: {
				db: ctx.db,
				user: {
					id: ctx.user.id,
					teamId: ctx.team.id,
					email: ctx.user.email,
					isSystemAdmin: false,
				},
				capabilities: new Set<Capability>(capabilities),
			},
			request: new Request('http://localhost/api/admin/collab.loadCheck', { method: 'POST' }),
		} as never);
	}

	it('should return the report to a team admin', async () => {
		const ctx = await seed();

		const res = await call(ctx, ['settings.team_edit']);

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			ok: true,
			data: {
				checked: 1,
				truncated: false,
				unloadable: [{ id: ctx.documentId, title: 'Broken' }],
			},
		});
	});

	it('should refuse a member without the team settings capability', async () => {
		const ctx = await seed();

		const res = await call(ctx, []);

		expect(res.status).toBe(403);
	});
});
