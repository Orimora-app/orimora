import { Node, mergeAttributes } from '@tiptap/core';

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		linkCard: {
			setLinkCard: (attrs: LinkCardAttributes) => ReturnType;
		};
	}
}

export interface LinkCardAttributes {
	url: string;
	title?: string | null;
	description?: string | null;
	siteName?: string | null;
}

/**
 * A rich preview of any URL — the fallback for everything `resolveEmbedUrl`
 * cannot frame. Deliberately NOT an iframe: a card runs no foreign code, so it
 * works for arbitrary links without widening the embed allowlist.
 *
 * It renders no remote image on purpose. `img-src` is `'self' data: blob:`, so
 * an og:image would be blocked by the CSP exactly like the iframe was before
 * a3cd4c0 — and relaxing `img-src` to `https:` would turn every card into a
 * tracking pixel for the linked site. Showing a thumbnail needs a server-side
 * image proxy first; see the stage 3 notes in
 * `audit/2026-09-11-embeds-beyond-the-allowlist.md`.
 *
 * `url` and `title` are the contract; `description` and `siteName` are a cache
 * of what the page said when it was inserted and may be refetched at any time.
 */
export const LinkCard = Node.create({
	name: 'linkCard',
	group: 'block',
	atom: true,
	draggable: true,
	selectable: true,

	addAttributes() {
		return {
			url: {
				default: null as string | null,
				parseHTML: (el) => el.getAttribute('data-link-card-url'),
				renderHTML: (attrs) =>
					attrs.url ? { 'data-link-card-url': attrs.url as string } : {},
			},
			title: {
				default: null as string | null,
				parseHTML: (el) => el.getAttribute('data-link-card-title'),
				renderHTML: (attrs) =>
					attrs.title ? { 'data-link-card-title': attrs.title as string } : {},
			},
			description: {
				default: null as string | null,
				parseHTML: (el) => el.getAttribute('data-link-card-description'),
				renderHTML: (attrs) =>
					attrs.description
						? { 'data-link-card-description': attrs.description as string }
						: {},
			},
			siteName: {
				default: null as string | null,
				parseHTML: (el) => el.getAttribute('data-link-card-site'),
				renderHTML: (attrs) =>
					attrs.siteName ? { 'data-link-card-site': attrs.siteName as string } : {},
			},
		};
	},

	parseHTML() {
		return [{ tag: 'div[data-link-card-url]' }];
	},

	renderHTML({ node, HTMLAttributes }) {
		const url = node.attrs.url as string | null;
		if (!url) {
			return [
				'div',
				mergeAttributes(HTMLAttributes, { class: 'link-card link-card--empty' }),
				'Invalid link',
			];
		}
		const title = (node.attrs.title as string | null) ?? url;
		const description = node.attrs.description as string | null;
		const siteName = (node.attrs.siteName as string | null) ?? hostOf(url);

		const body: unknown[] = [['span', { class: 'link-card__title' }, title]];
		if (description) body.push(['span', { class: 'link-card__description' }, description]);
		if (siteName) body.push(['span', { class: 'link-card__site' }, siteName]);

		return [
			'div',
			mergeAttributes(HTMLAttributes, { class: 'link-card' }),
			[
				'a',
				{
					href: url,
					target: '_blank',
					// noopener/noreferrer: the card links to arbitrary third-party
					// pages, which must not get a handle on our window.
					rel: 'noopener noreferrer nofollow',
				},
				...body,
			],
		];
	},

	addCommands() {
		return {
			setLinkCard:
				(attrs: LinkCardAttributes) =>
				({ commands }) => {
					if (!attrs.url) return false;
					return commands.insertContent({ type: this.name, attrs });
				},
		};
	},
});

/** Host without `www.`, used as the fallback source label. */
function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return '';
	}
}
