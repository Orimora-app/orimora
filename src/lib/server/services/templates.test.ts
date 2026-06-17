import { sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll } from 'vitest';
import {
	createDocumentTemplate,
	getTemplateForTeam,
	listTemplatesForTeam,
	updateDocumentTemplate,
	deleteDocumentTemplate,
	duplicateDocumentTemplate,
	EMPTY_TIPTAP_DOCUMENT,
} from './templates';
import { createDocument } from './documents';
import { createCollection } from './collections';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import type { DbOrTx } from '$lib/server/db';

async function ensureDocumentTemplatesTable(db: DbOrTx): Promise<void> {
	await db.execute(sql`
		CREATE TABLE IF NOT EXISTS "document_templates" (
			"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
			"team_id" uuid NOT NULL,
			"name" text NOT NULL,
			"title" text DEFAULT 'Untitled' NOT NULL,
			"emoji" text,
			"content" jsonb NOT NULL,
			"text" text DEFAULT '' NOT NULL,
			"default_collection_id" uuid,
			"created_by_id" uuid,
			"created_at" timestamp with time zone DEFAULT now() NOT NULL,
			"updated_at" timestamp with time zone DEFAULT now() NOT NULL
		)
	`);
	/* Idempotent: after migrations the table + constraints already exist; DO/EXCEPTION is unreliable via some clients. */
	await db.execute(sql`
		DO $$
		BEGIN
			IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_templates_team_id_teams_id_fk') THEN
				ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_team_id_teams_id_fk"
					FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE CASCADE;
			END IF;
			IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_templates_default_collection_id_collections_id_fk') THEN
				ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_default_collection_id_collections_id_fk"
					FOREIGN KEY ("default_collection_id") REFERENCES "public"."collections"("id") ON DELETE SET NULL;
			END IF;
			IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_templates_created_by_id_users_id_fk') THEN
				ALTER TABLE "document_templates" ADD CONSTRAINT "document_templates_created_by_id_users_id_fk"
					FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE SET NULL;
			END IF;
		END $$
	`);
	await db.execute(
		sql`CREATE INDEX IF NOT EXISTS "document_templates_team_id_idx" ON "document_templates" ("team_id")`
	);
}

describe('Templates service (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		await ensureDocumentTemplatesTable(db);
		const { team, user } = await seedTestTeam(`tmpl-${Date.now()}`, db);
		teamId = team.id;
		userId = user.id;
	});

	it('createDocumentTemplate stores empty body and plain text', async () => {
		const db = getDb();
		const row = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Meeting notes',
		});
		expect(row).toBeTruthy();
		expect(row?.name).toBe('Meeting notes');
		expect(row?.content).toEqual(EMPTY_TIPTAP_DOCUMENT);
		expect(row?.text).toBe('');
	});

	it('listTemplatesForTeam returns sorted names', async () => {
		const db = getDb();
		await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Zebra',
		});
		await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Alpha',
		});
		const list = await listTemplatesForTeam(db, teamId);
		const names = list.map((t) => t.name);
		expect(names).toContain('Alpha');
		expect(names).toContain('Zebra');
		const sorted = [...names].sort((a, b) => a.localeCompare(b));
		expect(names).toEqual(sorted);
	});

	it('getTemplateForTeam returns null for other team id', async () => {
		const db = getDb();
		const t = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Scoped',
		});
		expect(
			await getTemplateForTeam(db, t!.id, '00000000-0000-4000-8000-000000000099')
		).toBeNull();
	});

	it('createDocument uses template title, body, default collection', async () => {
		const db = getDb();
		const col = await createCollection(db, {
			teamId,
			name: 'Inbox',
			createdById: userId,
		});
		const template = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Spec',
			title: 'From template',
			content: {
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						content: [{ type: 'text', text: 'Hello template' }],
					},
				],
			},
			defaultCollectionId: col.id,
		});
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			templateId: template!.id,
		});
		expect(doc.title).toBe('From template');
		expect(doc.collectionId).toBe(col.id);
		expect((doc.content as { content?: unknown[] })?.content?.length).toBeGreaterThan(0);
		expect(doc.text).toContain('Hello template');
	});

	it('createDocument overrides template collection when collectionId is set', async () => {
		const db = getDb();
		const colA = await createCollection(db, { teamId, name: 'A', createdById: userId });
		const colB = await createCollection(db, { teamId, name: 'B', createdById: userId });
		const template = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Dual col',
			defaultCollectionId: colA.id,
		});
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			templateId: template!.id,
			collectionId: colB.id,
		});
		expect(doc.collectionId).toBe(colB.id);
	});

	it('updateDocumentTemplate changes fields and refreshes text when content changes', async () => {
		const db = getDb();
		const t = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Updatable',
			title: 'T1',
		});
		const updated = await updateDocumentTemplate(db, teamId, t!.id, {
			name: 'Renamed',
			title: 'T2',
		});
		expect(updated?.name).toBe('Renamed');
		expect(updated?.title).toBe('T2');
		const rich = await updateDocumentTemplate(db, teamId, t!.id, {
			content: {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }],
			},
		});
		expect(rich?.text).toContain('Hi');
	});

	it('deleteDocumentTemplate removes row for team', async () => {
		const db = getDb();
		const t = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'To delete',
		});
		const del = await deleteDocumentTemplate(db, t!.id, teamId);
		expect(del?.id).toBe(t!.id);
		expect(await getTemplateForTeam(db, t!.id, teamId)).toBeNull();
	});

	it('duplicateDocumentTemplate copies body and picks unique name', async () => {
		const db = getDb();
		const t = await createDocumentTemplate(db, {
			teamId,
			createdById: userId,
			name: 'Original',
			title: 'Doc title',
			content: {
				type: 'doc',
				content: [{ type: 'paragraph', content: [{ type: 'text', text: 'X' }] }],
			},
		});
		const d1 = await duplicateDocumentTemplate(db, teamId, t!.id, userId);
		expect(d1?.name).toBe('Original (copy)');
		const d2 = await duplicateDocumentTemplate(db, teamId, t!.id, userId);
		expect(d2?.name).toBe('Original (copy 2)');
		expect(d1?.title).toBe('Doc title');
		expect((d1?.content as { content?: unknown[] })?.content?.length).toBeGreaterThan(0);
	});
});
