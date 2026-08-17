import type { Page } from '@playwright/test';

export const SEED_COLLECTION_NAME = 'E2E Seed Collection';
export const SEED_DOCUMENT_TITLE = 'E2E Seed Document';

/**
 * TD-2: seeds the shared workspace with one collection and one document so the
 * interaction specs (editor, documents, sidebar menus) have something to act
 * on — a fresh DB otherwise renders "No documents yet" and every `.action-btn`
 * click times out.
 *
 * Runs once from global-setup on the already-authenticated page and goes
 * through the app's own JSON API (`page.request` shares the browser context's
 * session cookie). Idempotent: a rerun against a non-fresh local DB finds the
 * collection by name and skips creation.
 */
export async function seedWorkspace(page: Page): Promise<void> {
	const list = await page.request.get('/api/collections.list');
	if (!list.ok()) {
		throw new Error(`E2E seed: collections.list failed with ${list.status()}`);
	}
	const { data: collections } = (await list.json()) as {
		data: Array<{ id: string; name: string }>;
	};

	if (collections.some((c) => c.name === SEED_COLLECTION_NAME)) return;

	const created = await page.request.post('/api/collections.create', {
		data: { name: SEED_COLLECTION_NAME },
	});
	if (!created.ok()) {
		throw new Error(`E2E seed: collections.create failed with ${created.status()}`);
	}
	const { data: collection } = (await created.json()) as { data: { id: string } };

	const doc = await page.request.post('/api/documents.create', {
		data: { collectionId: collection.id, title: SEED_DOCUMENT_TITLE },
	});
	if (!doc.ok()) {
		throw new Error(`E2E seed: documents.create failed with ${doc.status()}`);
	}
}
