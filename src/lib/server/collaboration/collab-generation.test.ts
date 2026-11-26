import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { yjsDocuments } from '#lib/server/db/schema/index.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { parseCollabGenerationMessage } from '#lib/shared/collab-messages.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { persistYState } from './body-projection';
import { loadCollabInitialState } from './collab-load';
import { announceGeneration, getGeneration } from './collab-generation';

describe('Yjs generation (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('generation-' + Date.now(), getDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
	});

	/** A document as the editor finds it: loaded, so its state row exists. */
	async function loadedDoc() {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Gen',
		});
		await loadCollabInitialState(getDb(), created.id);
		return created;
	}

	it('should have a generation once the document is loaded, also when empty', async () => {
		const created = await loadedDoc();

		expect(await getGeneration(getDb(), created.id)).toMatch(/^[0-9a-f-]{36}$/);
	});

	it('should keep the generation when the state is stored again', async () => {
		const created = await loadedDoc();
		const before = await getGeneration(getDb(), created.id);

		await persistYState(getDb(), created.id, Buffer.from([0, 0]));

		expect(await getGeneration(getDb(), created.id)).toBe(before);
	});

	it('should give a rebuilt state a new generation', async () => {
		const created = await loadedDoc();
		const before = await getGeneration(getDb(), created.id);

		await getDb().delete(yjsDocuments).where(eq(yjsDocuments.documentId, created.id));
		await loadCollabInitialState(getDb(), created.id);

		expect(await getGeneration(getDb(), created.id)).not.toBe(before);
	});

	it('should send the generation to the connecting editor', async () => {
		const created = await loadedDoc();
		const sent: string[] = [];

		await announceGeneration(getDb(), {
			documentName: created.id,
			connection: { sendStateless: (p) => sent.push(p) },
		});

		expect(sent).toHaveLength(1);
		const message = parseCollabGenerationMessage(sent[0]!);
		expect(message?.generation).toBe(await getGeneration(getDb(), created.id));
		// With what the database holds, so changes stored while a tab was away
		// are confirmed to it on reconnect.
		const [row] = await getDb()
			.select()
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, created.id));
		expect(message?.stateVector).toBe(
			Buffer.from(Y.encodeStateVectorFromUpdate(row!.state)).toString('base64')
		);
	});

	it('should send nothing for a document without a state', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Gen',
		});
		const sent: string[] = [];

		await announceGeneration(getDb(), {
			documentName: created.id,
			connection: { sendStateless: (p) => sent.push(p) },
		});

		expect(sent).toHaveLength(0);
	});
});
