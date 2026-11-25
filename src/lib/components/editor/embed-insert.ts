import type { Editor } from '@tiptap/core';
import { toast } from '#lib/stores/toast.svelte.ts';
import { embedUrlDialog } from '#lib/stores/embed-url-dialog.svelte.ts';
import { resolveEmbedUrl, toHttpsUrl } from '#lib/utils/embed-url.ts';
import { logger } from '#lib/logger.ts';

/**
 * A meta description is usually around 160 characters, but nothing stops a page
 * from shipping kilobytes. Cut it at the source: the card stays readable and the
 * document does not carry someone else's essay.
 */
const MAX_DESCRIPTION = 200;

function trimDescription(text: string | null | undefined): string | null {
	if (!text) return null;
	const clean = text.replace(/\s+/g, ' ').trim();
	if (!clean) return null;
	return clean.length > MAX_DESCRIPTION ? `${clean.slice(0, MAX_DESCRIPTION - 1)}…` : clean;
}

interface UnfurlResponse {
	ok?: boolean;
	data?: {
		title: string | null;
		description: string | null;
		siteName: string | null;
	};
}

/**
 * Opens the embed URL dialog and inserts the best available block: an iframe
 * embed for an allowlisted provider, otherwise a link card.
 *
 * The card is what makes "paste any URL" work without widening the iframe
 * allowlist — it shows the page's own title and description but runs none of
 * its code.
 */
export async function insertEmbedIntoEditor(editor: Editor): Promise<void> {
	try {
		const raw = await embedUrlDialog.request();
		if (raw === null) return;
		const trimmed = raw.trim();
		if (!trimmed) return;

		const r = resolveEmbedUrl(trimmed);
		if (r.ok) {
			const ok = editor
				.chain()
				.focus()
				.insertContent({ type: 'blockEmbed', attrs: { src: r.src, title: r.title } })
				.run();
			toast[ok ? 'success' : 'error'](ok ? 'Embed inserted' : 'Could not insert embed');
			return;
		}

		const url = toHttpsUrl(trimmed);
		if (!url) {
			toast.error(r.reason);
			return;
		}
		await insertLinkCard(editor, url.toString());
	} catch (err) {
		toast.error(err instanceof Error ? err.message : 'Embed failed');
	}
}

/**
 * Fetches the page metadata and inserts a card. A failed lookup is not an
 * error: a card carrying only the URL is still better than nothing, and the
 * unfurl endpoint legitimately refuses private or unreachable targets.
 */
async function insertLinkCard(editor: Editor, url: string): Promise<void> {
	let data: UnfurlResponse['data'] | undefined;
	try {
		const res = await fetch('/api/urls.unfurl', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ url }),
		});
		const json = (await res.json()) as UnfurlResponse;
		if (json.ok) data = json.data;
	} catch (err) {
		logger.warn('Link card unfurl failed, inserting bare card', { error: err });
	}

	const ok = editor
		.chain()
		.focus()
		.insertContent({
			type: 'linkCard',
			attrs: {
				url,
				title: data?.title ?? null,
				description: trimDescription(data?.description),
				siteName: data?.siteName ?? null,
			},
		})
		.run();
	toast[ok ? 'success' : 'error'](ok ? 'Link card inserted' : 'Could not insert link card');
}
