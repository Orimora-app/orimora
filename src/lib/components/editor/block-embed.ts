import { Node, mergeAttributes } from '@tiptap/core';
import { resolveEmbedUrl } from '#lib/utils/embed-url.ts';

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		blockEmbed: {
			setBlockEmbed: (url: string) => ReturnType;
		};
	}
}

export const BlockEmbed = Node.create({
	name: 'blockEmbed',
	group: 'block',
	atom: true,
	draggable: true,
	selectable: true,

	addAttributes() {
		return {
			src: {
				default: null as string | null,
				parseHTML: (el) => el.getAttribute('data-embed-src'),
				renderHTML: (attrs) => {
					if (!attrs.src) return {};
					return { 'data-embed-src': attrs.src };
				},
			},
			title: {
				default: 'Embedded content',
				parseHTML: (el) => el.getAttribute('data-embed-title') ?? 'Embedded content',
				renderHTML: (attrs) => ({ 'data-embed-title': attrs.title }),
			},
		};
	},

	parseHTML() {
		return [{ tag: 'div[data-embed-src]' }];
	},

	renderHTML({ node, HTMLAttributes }) {
		const src = node.attrs.src as string | null;
		const title = (node.attrs.title as string) || 'Embedded content';
		if (!src) {
			return [
				'div',
				mergeAttributes(HTMLAttributes, { class: 'block-embed block-embed--empty' }),
				'Invalid embed',
			];
		}
		return [
			'div',
			mergeAttributes(HTMLAttributes, { class: 'block-embed' }),
			[
				'iframe',
				{
					src,
					title,
					loading: 'lazy',
					referrerpolicy: 'strict-origin-when-cross-origin',
					allowfullscreen: 'true',
					allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share',
				},
			],
		];
	},

	addCommands() {
		return {
			setBlockEmbed:
				(url: string) =>
				({ commands }) => {
					const r = resolveEmbedUrl(url);
					if (!r.ok) return false;
					return commands.insertContent({
						type: this.name,
						attrs: { src: r.src, title: r.title },
					});
				},
		};
	},
});
