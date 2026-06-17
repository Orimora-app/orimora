import { describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import { applyLinkDialogResult } from './link-edit';

function mockEditor() {
	const run = vi.fn(() => true);
	const chain = vi.fn(() => ({
		focus: vi.fn().mockReturnThis(),
		extendMarkRange: vi.fn().mockReturnThis(),
		unsetLink: vi.fn().mockReturnValue({ run }),
		setLink: vi.fn().mockReturnValue({ run }),
	}));
	return { chain, run } as unknown as Editor & { chain: ReturnType<typeof vi.fn> };
}

describe('applyLinkDialogResult', () => {
	it('does nothing when url is null', () => {
		const editor = mockEditor();
		applyLinkDialogResult(editor, null);
		expect(editor.chain).not.toHaveBeenCalled();
	});

	it('unsets link when url is empty string', () => {
		const editor = mockEditor();
		applyLinkDialogResult(editor, '');
		expect(editor.chain).toHaveBeenCalled();
		const c = (editor as { chain: ReturnType<typeof vi.fn> }).chain.mock.results[0]?.value;
		expect(c.unsetLink).toHaveBeenCalled();
	});

	it('sets link href for non-empty url', () => {
		const editor = mockEditor();
		applyLinkDialogResult(editor, 'https://example.com');
		const c = (editor as { chain: ReturnType<typeof vi.fn> }).chain.mock.results[0]?.value;
		expect(c.setLink).toHaveBeenCalledWith({ href: 'https://example.com' });
	});
});
