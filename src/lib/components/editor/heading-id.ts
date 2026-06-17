import { Extension } from '@tiptap/core';

/**
 * Adds an optional `id` attribute to heading nodes so `## Title {#anchor}`
 * markdown round-trips and headings can be deep-linked / drive a table of
 * contents.
 *
 * Implemented as a GLOBAL attribute on the existing `heading` node (rather than
 * replacing StarterKit's Heading) so it composes without a duplicate-extension
 * warning. The id is read from / written to the element's `id` attribute —
 * exactly what `markdown-it-attrs` emits for `{#id}` and what
 * `tiptapJsonToMarkdown` serializes back to `{#id}`.
 */
export const HeadingId = Extension.create({
	name: 'headingId',

	addGlobalAttributes() {
		return [
			{
				types: ['heading'],
				attributes: {
					id: {
						default: null,
						parseHTML: (element) => element.getAttribute('id') || null,
						renderHTML: (attributes) =>
							attributes.id ? { id: attributes.id as string } : {},
					},
				},
			},
		];
	},
});
