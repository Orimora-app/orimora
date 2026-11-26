/**
 * The collaborative body end to end (design v3, §12 P6 and P8): the editor
 * sends the body only over the collaboration socket, the server stores it
 * with its revision and backlinks, and typing that never reached the server
 * survives a closed tab in the browser's local buffer.
 *
 * Documents are created through the JSON API and opened by URL, so the specs
 * do not depend on sidebar labels or the account's language. The collaboration
 * socket is routed through Playwright to cut it the way a network outage does.
 */
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';
import { SEED_COLLECTION_NAME } from './helpers/seed';

test.use({ storageState: AUTH_STATE_FILE, viewport: { width: 375, height: 800 } });

async function createDocument(page: Page, title: string): Promise<string> {
	const list = await page.request.get('/api/collections.list');
	const { data: collections } = (await list.json()) as {
		data: Array<{ id: string; name: string }>;
	};
	const collection = collections.find((c) => c.name === SEED_COLLECTION_NAME);
	if (!collection) throw new Error('E2E seed collection missing');
	const created = await page.request.post('/api/documents.create', {
		data: { collectionId: collection.id, title },
	});
	expect(created.ok()).toBe(true);
	return ((await created.json()) as { data: { id: string } }).data.id;
}

/** Opens a document and waits until the editor may be typed into (first sync done). */
async function openEditable(page: Page, id: string): Promise<void> {
	await page.goto(`/doc/${id}`);
	const editor = page.locator('.ProseMirror[contenteditable="true"]');
	await expect(editor).toBeVisible({ timeout: 15_000 });
	await editor.click();
	await page.keyboard.press('End');
}

/** What the server has stored of a document: its timeline of stored changes. */
async function storedChanges(page: Page, id: string): Promise<Array<{ origin: string }>> {
	const res = await page.request.get(`/api/documents.history?id=${id}`);
	return ((await res.json()) as { data: Array<{ origin: string }> }).data;
}

/** The page data the server renders for a document (title, backlinks, body). */
async function pageData(page: Page, id: string): Promise<string> {
	return (await page.request.get(`/doc/${id}/__data.json`)).text();
}

/** Whether closing the tab now would ask first (a `beforeunload` handler objects). */
function closingWouldAsk(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const event = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(event);
		return event.defaultPrevented;
	});
}

/**
 * Routes the collaboration socket through the test. While `offline` is set, the
 * connection is cut and every reconnect refused, like a network outage.
 */
async function routeCollab(page: Page) {
	const open = new Set<WebSocketRoute>();
	const state = { offline: false };
	await page.routeWebSocket(/\/collab/, (ws) => {
		if (state.offline) {
			void ws.close({ code: 4000, reason: 'offline' });
			return;
		}
		ws.connectToServer();
		open.add(ws);
		ws.onClose(() => open.delete(ws));
	});
	return {
		async goOffline() {
			state.offline = true;
			for (const ws of open) await ws.close({ code: 4000, reason: 'offline' });
		},
	};
}

test.describe('Collaborative body', { tag: '@smoke' }, () => {
	test('typing creates a stored revision and a backlink, without an HTTP save', async ({
		page,
		baseURL,
	}) => {
		const suffix = crypto.randomUUID().slice(0, 8);
		const targetId = await createDocument(page, `Target ${suffix}`);
		const sourceTitle = `Source ${suffix}`;
		const sourceId = await createDocument(page, sourceTitle);
		const bodyOverHttp: string[] = [];
		page.on('request', (req) => {
			if (req.method() === 'POST' && req.url().includes('/api/documents.update')) {
				const data = req.postData() ?? '';
				if (data.includes('"content"') || data.includes('"text"')) bodyOverHttp.push(data);
			}
		});

		await openEditable(page, sourceId);
		// A typed URL becomes a link; a link to /doc/<id> is a backlink.
		await page.keyboard.type(`See ${baseURL}/doc/${targetId} for details.`);

		await expect(async () => {
			const changes = await storedChanges(page, sourceId);
			expect(changes.some((c) => c.origin === 'editor')).toBe(true);
		}).toPass({ timeout: 20_000 });
		await expect(async () => {
			expect(await pageData(page, targetId)).toContain(sourceTitle);
		}).toPass({ timeout: 20_000 });
		expect(bodyOverHttp).toEqual([]);
	});

	test('typing during an outage survives closing the tab and reaches the server', async ({
		context,
	}) => {
		const page = await context.newPage();
		const collab = await routeCollab(page);
		const id = await createDocument(page, `Outage ${crypto.randomUUID().slice(0, 8)}`);
		await openEditable(page, id);
		await page.keyboard.type('Stored first.');
		await expect(async () => {
			expect(await pageData(page, id)).toContain('Stored first.');
		}).toPass({ timeout: 20_000 });

		await collab.goOffline();
		await page.keyboard.type(' Typed offline.');
		// Kept on this device: once it is written, closing the tab no longer asks.
		await expect.poll(() => closingWouldAsk(page)).toBe(false);
		await page.close();

		const next = await context.newPage();
		await routeCollab(next);
		await next.goto(`/doc/${id}`);

		await expect(next.locator('.ProseMirror')).toContainText('Typed offline.', {
			timeout: 15_000,
		});
		await expect(async () => {
			expect(await pageData(next, id)).toContain('Typed offline.');
		}).toPass({ timeout: 20_000 });
	});

	test('a second tab on the same document leaves the first tab’s buffer alone', async ({
		context,
	}) => {
		const first = await context.newPage();
		const collab = await routeCollab(first);
		const id = await createDocument(first, `Two tabs ${crypto.randomUUID().slice(0, 8)}`);
		await openEditable(first, id);
		await collab.goOffline();
		await first.keyboard.type('Only in the first tab.');
		const buffers = (p: Page) =>
			p.evaluate(async () =>
				(await indexedDB.databases())
					.map((d) => d.name ?? '')
					.filter((n) => n.startsWith('orimora-buffer:'))
			);
		await expect.poll(() => buffers(first)).toHaveLength(1);
		const [firstBuffer] = await buffers(first);

		const second = await context.newPage();
		await routeCollab(second);
		await openEditable(second, id);
		await second.keyboard.type(' From the second tab.');

		// The second tab may not adopt or delete a buffer whose tab is still open.
		expect(await buffers(second)).toContain(firstBuffer);
		await expect(second.locator('.ProseMirror')).not.toContainText('Only in the first tab.');

		// Once the first tab is gone, its buffer is adopted on the next open.
		await expect.poll(() => closingWouldAsk(first)).toBe(false);
		await first.close();
		await second.reload();
		await expect(second.locator('.ProseMirror')).toContainText('Only in the first tab.', {
			timeout: 15_000,
		});
	});
});
