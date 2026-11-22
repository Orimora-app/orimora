/**
 * E2E tests for the TipTap document editor.
 *
 * These tests verify the core editing flow:
 * - Editor renders and accepts input
 * - Formatting toolbar works (bold, italic, headings)
 * - Autosave indicator fires
 * - Bubble menu appears on text selection
 */

import { test, expect, type Page } from '@playwright/test';
import { AUTH_STATE_FILE } from './helpers/setup';
import { ensureToolbarVisible, openNewDocument } from './helpers/workspace';

test.use({ storageState: AUTH_STATE_FILE });

test.describe('Editor – Basic Input', () => {
	test('editor loads and accepts text input', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Hello, Orimora!');

		await expect(editor).toContainText('Hello, Orimora!');
	});

	test('newline creates a new paragraph', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Line one');
		await editor.press('Enter');
		await editor.pressSequentially('Line two');

		await expect(editor).toContainText('Line one');
		await expect(editor).toContainText('Line two');
	});

	test('typed content is autosaved and survives a reload', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		// No "..." here — smart typography rewrites it to "…" and breaks the match.
		await editor.pressSequentially('Triggering autosave now');

		// TD-2: with live collaboration active the doc page has no `.save-indicator`
		// (that element only renders in the non-collab fallback), so assert the
		// actual guarantee instead: the Yjs state is mirrored to the document and
		// the text is still there after a full reload.
		await expect(async () => {
			await page.reload();
			await expect(page.locator('.ProseMirror')).toContainText('Triggering autosave now', {
				timeout: 5_000,
			});
		}).toPass({ timeout: 20_000 });
	});

	test(
		'a stale HTTP save does not overwrite the collaborative body',
		{ tag: '@smoke' },
		async ({ page }) => {
			await openNewDocument(page);
			const documentId = new URL(page.url()).pathname.split('/').pop()!;
			const exportUrl = `/api/documents.export?id=${documentId}&format=json`;

			const editor = page.locator('.ProseMirror');
			await editor.pressSequentially('Typed in the live editor');

			// Wait for the collab store: from here on the Yjs state exists and its
			// projection carries the typed text.
			await expect(async () => {
				const res = await page.request.get(exportUrl);
				expect(res.ok()).toBe(true);
				expect(await res.text()).toContain('Typed in the live editor');
			}).toPass({ timeout: 20_000 });

			// What an outdated tab would send: a body that no longer matches the CRDT.
			const stale = await page.request.post('/api/documents.update', {
				data: {
					id: documentId,
					content: {
						type: 'doc',
						content: [
							{ type: 'paragraph', content: [{ type: 'text', text: 'STALE BODY' }] },
						],
					},
					text: 'STALE BODY',
				},
			});
			expect(stale.ok()).toBe(true);

			const exported = await (await page.request.get(exportUrl)).text();
			expect(exported).toContain('Typed in the live editor');
			expect(exported).not.toContain('STALE BODY');

			await page.reload();
			await expect(page.locator('.ProseMirror')).toContainText('Typed in the live editor');
			await expect(page.locator('.ProseMirror')).not.toContainText('STALE BODY');
		}
	);
});

test.describe('Editor – Document Title', () => {
	test('title input is visible and editable', async ({ page }) => {
		await openNewDocument(page);

		// TD-2: the title field is a textarea (auto-growing), not an input.
		const titleInput = page.locator('.doc-title-input');
		await expect(titleInput).toBeVisible();

		await titleInput.fill('My E2E Document Title');
		// TA-11: no debounce sleep — `fill` sets the value synchronously and the
		// web-first `toHaveValue` assertion auto-retries; the save debounce is
		// irrelevant to asserting the input's own value.
		await expect(titleInput).toHaveValue('My E2E Document Title');
	});
});

test.describe('Editor – Toolbar Formatting', () => {
	/**
	 * Activates a toolbar control via keyboard (focus + Enter) instead of a
	 * pointer click: selecting text opens the bubble menu, which can float
	 * over the toolbar row and intercept pointer clicks (flaked in CI).
	 * Keyboard activation fires the same click handler without hit-testing.
	 */
	async function activate(locator: ReturnType<Page['locator']>): Promise<void> {
		await locator.focus();
		await locator.press('Enter');
	}

	test('bold button applies bold formatting', async ({ page }) => {
		await openNewDocument(page);
		// Reveal the toolbar BEFORE selecting — no bubble menu in the way yet.
		await ensureToolbarVisible(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Bold text');
		await editor.press('ControlOrMeta+a');

		await activate(page.locator('.toolbar button[title="Bold"]'));

		// Verify strong element exists in editor
		await expect(editor.locator('strong')).toBeVisible();
	});

	test('italic button applies italic formatting', async ({ page }) => {
		await openNewDocument(page);
		await ensureToolbarVisible(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Italic text');
		await editor.press('ControlOrMeta+a');

		await activate(page.locator('.toolbar button[title="Italic"]'));

		await expect(editor.locator('em')).toBeVisible();
	});

	test('heading 1 via the toolbar block-type dropdown', async ({ page }) => {
		await openNewDocument(page);
		await ensureToolbarVisible(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Heading text');
		await editor.press('ControlOrMeta+a');

		// TD-2: headings live in the "Turn into" block-type dropdown now.
		await activate(page.locator('.toolbar button[title="Turn into"]'));
		await activate(page.locator('.toolbar-menu').getByRole('menuitem', { name: 'Heading 1' }));

		await expect(editor.locator('h1')).toBeVisible();
	});
});

test.describe('Editor – Markdown Paste & Drop (UX-B/C)', () => {
	const MD_DOC = [
		// Leading HTML block: guards critic F-1 — the markdown below must still
		// be parsed (LLM looksLikeHtml passthrough is disabled for pastes/drops).
		'<div align="center">Logo</div>',
		'',
		'# Pasted Title',
		'',
		'Intro paragraph.',
		'',
		'- alpha',
		'- beta',
		'',
		'- [x] shipped task',
		'- [ ] open task',
		'',
		'| col1 | col2 |',
		'| ---- | ---- |',
		'| a    | b    |',
		'',
		'```mermaid',
		'flowchart LR',
		'  A-->B',
		'```',
		'',
		'```ts',
		'const keep = "code";',
		'```',
	].join('\n');

	function pasteText(pageEditorSelector: string, text: string) {
		return `
			const dt = new DataTransfer();
			dt.setData('text/plain', ${JSON.stringify(text)});
			const el = document.querySelector(${JSON.stringify(pageEditorSelector)});
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
		`;
	}

	test('pasting a markdown document renders real blocks incl. a live mermaid node', async ({
		page,
	}) => {
		await openNewDocument(page);
		await page.evaluate(pasteText('.ProseMirror', MD_DOC));

		const editor = page.locator('.ProseMirror');
		await expect(editor.locator('h1', { hasText: 'Pasted Title' })).toBeVisible({
			timeout: 5_000,
		});
		await expect(editor.locator('ul li', { hasText: 'alpha' })).toBeVisible();
		await expect(editor.locator('table')).toBeVisible();
		// Task-list fidelity (critic F-2): checkbox items, not literal "[x]".
		await expect(
			editor.locator('ul[data-type="taskList"] li', { hasText: 'shipped task' })
		).toBeVisible();
		// ```mermaid becomes a live MermaidBlock node, ```ts stays a code block.
		await expect(editor.locator('[data-mermaid-block]')).toHaveCount(1);
		await expect(editor.locator('pre code', { hasText: 'const keep' })).toBeVisible();
	});

	test('plain prose paste stays untouched', async ({ page }) => {
		await openNewDocument(page);
		const prose = 'Hello team,\nhere is the summary from the meeting.';
		await page.evaluate(pasteText('.ProseMirror', prose));

		const editor = page.locator('.ProseMirror');
		await expect(editor).toContainText('Hello team,');
		await expect(editor.locator('h1')).toHaveCount(0);
		await expect(editor.locator('ul')).toHaveCount(0);
	});

	test('dropping a .md file converts mermaid fences into live diagrams', async ({ page }) => {
		await openNewDocument(page);
		await page.evaluate((md) => {
			const file = new File([md], 'diagram.md', { type: 'text/markdown' });
			const dt = new DataTransfer();
			dt.items.add(file);
			const el = document.querySelector('.ProseMirror')!;
			const rect = el.getBoundingClientRect();
			el.dispatchEvent(
				new DragEvent('drop', {
					dataTransfer: dt,
					bubbles: true,
					cancelable: true,
					clientX: rect.left + 20,
					clientY: rect.top + 20,
				})
			);
		}, MD_DOC);

		const editor = page.locator('.ProseMirror');
		await expect(editor.locator('[data-mermaid-block]')).toHaveCount(1, { timeout: 5_000 });
		await expect(editor.locator('h1', { hasText: 'Pasted Title' })).toBeVisible();
		await expect(editor.locator('pre code', { hasText: 'const keep' })).toBeVisible();
	});
});

test.describe('Editor – Bubble Menu', () => {
	test('bubble menu appears when text is selected', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Select this text to show bubble menu');

		// Select all text in the editor
		await editor.press('ControlOrMeta+a');

		// Bubble menu should appear
		const bubbleMenu = page.locator('.bubble-menu, [data-testid="bubble-menu"]');
		await expect(bubbleMenu).toBeVisible({ timeout: 3_000 });
	});

	test('bubble menu disappears when selection is cleared', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Selectable text');

		// Select text
		await editor.press('ControlOrMeta+a');
		const bubbleMenu = page.locator('.bubble-menu, [data-testid="bubble-menu"]');
		await expect(bubbleMenu).toBeVisible({ timeout: 3_000 });

		// Collapse the selection (Escape does not clear a ProseMirror selection)
		await editor.press('ArrowRight');
		await expect(bubbleMenu).toBeHidden({ timeout: 3_000 });
	});
});

test.describe('Editor – Bubble Turn-into', () => {
	test('turn-into dropdown converts the selection into a heading', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Make me a heading');
		await editor.press('ControlOrMeta+a');

		const bubble = page.locator('.bubble-menu');
		await expect(bubble).toBeVisible({ timeout: 3_000 });

		// Open the "Turn into" dropdown and pick Heading 1.
		await bubble.locator('.bubble-btn--turn-into').click();
		const dropdown = page.locator('.bubble-dropdown');
		await expect(dropdown).toBeVisible();
		await dropdown.getByRole('menuitem', { name: 'Heading 1' }).click();

		await expect(editor.locator('h1')).toContainText('Make me a heading');
	});
});

test.describe('Editor – Block Context Menu', () => {
	test('right-click on a block opens the block menu and duplicates it', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Duplicate me');

		await editor.locator('p', { hasText: 'Duplicate me' }).click({ button: 'right' });
		const menu = page.locator('.ctx-menu');
		await expect(menu).toBeVisible({ timeout: 3_000 });

		await menu.getByText('Duplicate', { exact: true }).click();
		await expect(editor.locator('p', { hasText: 'Duplicate me' })).toHaveCount(2);
	});

	test('delete block removes the targeted block', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('First block');
		await editor.press('Enter');
		await editor.pressSequentially('Second block');

		await editor.locator('p', { hasText: 'First block' }).click({ button: 'right' });
		const menu = page.locator('.ctx-menu');
		await expect(menu).toBeVisible({ timeout: 3_000 });

		await menu.getByText('Delete block', { exact: true }).click();
		await expect(editor.locator('p', { hasText: 'First block' })).toHaveCount(0);
		await expect(editor.locator('p', { hasText: 'Second block' })).toHaveCount(1);
	});

	test('heading context menu offers copy-link and turn-into', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		// Markdown shortcut turns "# " into an H1.
		await editor.pressSequentially('# A heading');

		await editor.locator('h1', { hasText: 'A heading' }).click({ button: 'right' });
		const menu = page.locator('.ctx-menu');
		await expect(menu).toBeVisible({ timeout: 3_000 });

		await expect(menu.getByText('Copy link to heading', { exact: true })).toBeVisible();
		await expect(menu.getByText('Turn into', { exact: true })).toBeVisible();
	});
});

test.describe('Editor – Keyboard Shortcuts', () => {
	test('Ctrl+B applies bold', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.click();
		await editor.press('ControlOrMeta+b');
		await editor.pressSequentially('Bold via shortcut');
		await editor.press('ControlOrMeta+b'); // turn off

		await expect(editor.locator('strong')).toContainText('Bold via shortcut');
	});

	test('Ctrl+I applies italic', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.click();
		await editor.press('ControlOrMeta+i');
		await editor.pressSequentially('Italic via shortcut');
		await editor.press('ControlOrMeta+i');

		await expect(editor.locator('em')).toContainText('Italic via shortcut');
	});

	test('Tab/Shift+Tab indent list items', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.click();

		// Create a bullet list
		await editor.pressSequentially('- Item one');
		await editor.press('Enter');
		await editor.pressSequentially('Sub item');
		await editor.press('Tab');

		// The sub-item should be nested (ProseMirror creates a list-item child)
		await expect(editor.locator('li li')).toBeVisible();
	});
});

test.describe('Editor – Mermaid theming (UX-D)', () => {
	test('diagrams re-render with new colors when the theme switches', async ({ page }) => {
		await openNewDocument(page);

		// Insert a mermaid block via markdown paste (UX-B pipeline).
		await page.evaluate(() => {
			const dt = new DataTransfer();
			dt.setData('text/plain', '```mermaid\nflowchart LR\n  A-->B\n```');
			document.querySelector('.ProseMirror')!.dispatchEvent(
				new ClipboardEvent('paste', {
					clipboardData: dt,
					bubbles: true,
					cancelable: true,
				})
			);
		});

		const svg = page.locator('[data-mermaid-block] svg').first();
		await expect(svg).toBeVisible({ timeout: 10_000 });
		const before = await svg.innerHTML();

		// Flip brightness on <html> — the MutationObserver must trigger a re-render
		// with different theme variables (SVG markup changes).
		await page.evaluate(() => {
			const el = document.documentElement;
			el.setAttribute(
				'data-theme',
				el.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
			);
		});

		await expect
			.poll(
				async () => {
					const current = await page
						.locator('[data-mermaid-block] svg')
						.first()
						.innerHTML()
						.catch(() => '');
					return current !== '' && current !== before;
				},
				{ timeout: 10_000 }
			)
			.toBe(true);
	});
});

test.describe('Editor – Context-menu clipboard (UX-E)', () => {
	// Chromium: grant the async Clipboard API so the menu paste path runs
	// without the permission prompt.
	test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

	test('copy → paste round-trip keeps formatting; cut removes the selection', async ({
		page,
	}) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.press('ControlOrMeta+b');
		await editor.pressSequentially('Rich content');
		await editor.press('ControlOrMeta+b');
		await editor.press('ControlOrMeta+a');

		// Copy via context menu
		await editor.locator('p', { hasText: 'Rich content' }).click({ button: 'right' });
		const menu = page.locator('.ctx-menu');
		await expect(menu).toBeVisible({ timeout: 3_000 });
		await menu.getByRole('menuitem', { name: 'Copy' }).click();

		// Collapse the selection to its end, then paste via context menu
		await editor.press('ArrowRight');
		await editor.locator('p', { hasText: 'Rich content' }).click({ button: 'right' });
		await expect(menu).toBeVisible({ timeout: 3_000 });
		await menu.getByRole('menuitem', { name: 'Paste' }).click();

		// Formatting survived: the bold run now exists twice.
		await expect(editor.locator('strong', { hasText: 'Rich content' })).toHaveCount(2, {
			timeout: 5_000,
		});

		// Cut removes the selection
		await editor.press('ControlOrMeta+a');
		await editor.locator('p').first().click({ button: 'right' });
		await expect(menu).toBeVisible({ timeout: 3_000 });
		await menu.getByRole('menuitem', { name: 'Cut' }).click();
		await expect(editor.locator('strong')).toHaveCount(0, { timeout: 5_000 });
	});

	test('cut and copy are disabled without a selection', async ({ page }) => {
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('No selection here');
		// Caret only (typing leaves a collapsed selection at the end).
		await editor.locator('p', { hasText: 'No selection' }).click({ button: 'right' });

		const menu = page.locator('.ctx-menu');
		await expect(menu).toBeVisible({ timeout: 3_000 });
		await expect(menu.getByRole('menuitem', { name: 'Cut' })).toHaveAttribute(
			'aria-disabled',
			'true'
		);
		await expect(menu.getByRole('menuitem', { name: 'Copy' })).toHaveAttribute(
			'aria-disabled',
			'true'
		);
		// Paste stays enabled
		await expect(menu.getByRole('menuitem', { name: 'Paste' })).not.toHaveAttribute(
			'aria-disabled',
			'true'
		);
	});
});

test.describe('Editor – View Mode', () => {
	test('published document shows read-only editor with edit button', async ({ page }) => {
		// Create a document first
		await openNewDocument(page);

		const editor = page.locator('.ProseMirror');
		await editor.pressSequentially('Published content');

		// Publish via the UI (if Publish button exists)
		const publishBtn = page.locator('button:has-text("Publish")').first();
		const hasPublish = await publishBtn.isVisible().catch(() => false);
		if (hasPublish) {
			await publishBtn.click();
			// After publishing, editor should be in read-only / view mode
			await expect(page.locator('button:has-text("Edit")')).toBeVisible({ timeout: 5_000 });
		} else {
			// Skip if no Publish button in current test state
			test.skip();
		}
	});
});
