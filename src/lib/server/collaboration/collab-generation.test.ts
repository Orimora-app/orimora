import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { parseCollabGenerationMessage } from '#lib/shared/collab-messages.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { persistYState } from './body-projection';
import { announceGeneration, getOrCreateGeneration } from './collab-generation';

describe('Yjs generation (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('generation-' + Date.now(), getDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
	});

	const newDoc = () => createDocument(getDb(), { teamId, createdById: userId, title: 'Gen' });

	it('should create an empty state row for a document opened empty, once', async () => {
		const created = await newDoc();

		const first = await getOrCreateGeneration(getDb(), created.id);
		const second = await getOrCreateGeneration(getDb(), created.id);

		expect(first).toMatch(/^[0-9a-f-]{36}$/);
		expect(second).toBe(first);
		const rows = await getDb()
			.select()
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, created.id));
		expect(rows).toHaveLength(1);
	});

	it('should keep the generation when the state is stored again', async () => {
		const created = await newDoc();
		const before = await getOrCreateGeneration(getDb(), created.id);

		await persistYState(getDb(), created.id, Buffer.from([0, 0]));

		expect(await getOrCreateGeneration(getDb(), created.id)).toBe(before);
	});

	it('should give a rebuilt state a new generation', async () => {
		const created = await newDoc();
		const before = await getOrCreateGeneration(getDb(), created.id);

		await getDb().delete(yjsDocuments).where(eq(yjsDocuments.documentId, created.id));

		expect(await getOrCreateGeneration(getDb(), created.id)).not.toBe(before);
	});

	it('should create nothing for a document in the trash', async () => {
		const created = await newDoc();
		await getDb()
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, created.id));

		expect(await getOrCreateGeneration(getDb(), created.id)).toBeNull();
		const rows = await getDb()
			.select()
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, created.id));
		expect(rows).toHaveLength(0);
	});

	it('should send the generation to the connecting editor', async () => {
		const created = await newDoc();
		const sent: string[] = [];

		await announceGeneration(getDb(), {
			documentName: created.id,
			connection: { sendStateless: (p) => sent.push(p) },
		});

		expect(sent).toHaveLength(1);
		expect(parseCollabGenerationMessage(sent[0]!)?.generation).toBe(
			await getOrCreateGeneration(getDb(), created.id)
		);
	});
});
