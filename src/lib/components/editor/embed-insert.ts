import type { Editor } from '@tiptap/core';
import { toast } from '$lib/stores/toast.svelte';
import { embedUrlDialog } from '$lib/stores/embed-url-dialog.svelte';
import { resolveEmbedUrl } from '$lib/utils/embed-url';

/**
 * Opens the embed URL dialog and inserts a validated block embed at the cursor.
 */
export async function insertEmbedIntoEditor(editor: Editor): Promise<void> {
	try {
		const raw = await embedUrlDialog.request();
		if (raw === null) return;
		const trimmed = raw.trim();
		if (!trimmed) return;
		const r = resolveEmbedUrl(trimmed);
		if (!r.ok) {
			toast.error(r.reason);
			return;
		}
		const ok = editor
			.chain()
			.focus()
			.insertContent({ type: 'blockEmbed', attrs: { src: r.src, title: r.title } })
			.run();
		if (!ok) toast.error('Could not insert embed');
		else toast.success('Embed inserted');
	} catch (err) {
		toast.error(err instanceof Error ? err.message : 'Embed failed');
	}
}
