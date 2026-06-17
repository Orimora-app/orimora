import type { Editor } from '@tiptap/core';

/**
 * Applies the result of the link URL dialog: cancel (null), remove link (''), or set href.
 */
export function applyLinkDialogResult(editor: Editor, url: string | null): void {
	if (url === null) return;
	if (url === '') {
		editor.chain().focus().extendMarkRange('link').unsetLink().run();
		return;
	}
	editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
}
