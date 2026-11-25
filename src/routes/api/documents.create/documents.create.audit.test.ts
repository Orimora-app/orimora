/**
 * A3-M-21: the document.create audit record must store IDs only — never the
 * document title. A restricted-collection title in audit metadata is readable by
 * any settings.audit admin AND exported verbatim to the external SIEM sink.
 */
import { describe, it, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createApiRequestEvent } from '../../../tests/helpers/mock-api-event';
import { createCollection } from '#lib/server/services/collections.ts';
import { auditEvents } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { POST } from './+server';

describe('documents.create — audit metadata is IDs-only (A3-M-21)', () => {
	const { getDb } = useTestTransaction();

	it('does not store the document title in the audit record', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('audit-noTitle-' + Date.now(), db);
		const col = await createCollection(db, {
			name: 'C',
			teamId: team.id,
			createdById: user.id,
		});

		const event = createApiRequestEvent({
			db,
			user,
			method: 'POST',
			path: '/api/documents.create',
			body: { title: 'Top Secret Restricted Title', collectionId: col.id },
			capabilities: new Set<Capability>(['document.create']),
		});

		const res = await POST(event);
		expect(res.status).toBe(201);
		const created = (await res.json()).data as { id: string };

		const [row] = await db
			.select({ metadata: auditEvents.metadata })
			.from(auditEvents)
			.where(and(eq(auditEvents.teamId, team.id), eq(auditEvents.action, 'document.create')));

		expect(row).toBeDefined();
		const metadata = row!.metadata as Record<string, unknown>;
		// The collection id is kept (non-sensitive); the title must be gone.
		expect(metadata.collectionId).toBe(col.id);
		expect(metadata).not.toHaveProperty('title');
		// The document is still identifiable by the audit record's resourceId.
		expect(created.id).toBeTruthy();
	});
});
