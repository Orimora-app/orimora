import { Mark, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

export interface CommentMarkOptions {
	HTMLAttributes: Record<string, string>;
	onCommentClick?: (commentId: string) => void;
}

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		commentMark: {
			setCommentMark: (commentId: string) => ReturnType;
			unsetCommentMark: () => ReturnType;
			removeCommentMarkById: (commentId: string) => ReturnType;
		};
	}
}

const commentClickPluginKey = new PluginKey('commentClick');

/**
 * TipTap mark for inline comments. Wraps selected text with a
 * data-comment-id attribute and a highlight style.
 */
export const CommentMark = Mark.create<CommentMarkOptions>({
	name: 'commentMark',

	addOptions() {
		return {
			HTMLAttributes: {},
			onCommentClick: undefined,
		};
	},

	addAttributes() {
		return {
			commentId: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-comment-id'),
				renderHTML: (attrs) => {
					if (!attrs.commentId) return {};
					return { 'data-comment-id': attrs.commentId };
				},
			},
		};
	},

	parseHTML() {
		return [{ tag: 'span[data-comment-id]' }];
	},

	renderHTML({ HTMLAttributes }) {
		return [
			'span',
			mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
				class: 'editor-comment-highlight',
			}),
			0,
		];
	},

	addCommands() {
		return {
			setCommentMark:
				(commentId: string) =>
				({ commands }) => {
					return commands.setMark(this.name, { commentId });
				},
			unsetCommentMark:
				() =>
				({ commands }) => {
					return commands.unsetMark(this.name);
				},
			removeCommentMarkById:
				(commentId: string) =>
				({ tr, state, dispatch }) => {
					const markType = state.schema.marks[this.name];
					if (!markType) return false;

					let found = false;
					state.doc.descendants((node, pos) => {
						node.marks.forEach((mark) => {
							if (mark.type === markType && mark.attrs.commentId === commentId) {
								tr.removeMark(pos, pos + node.nodeSize, mark);
								found = true;
							}
						});
					});

					if (found && dispatch) dispatch(tr);
					return found;
				},
		};
	},

	addProseMirrorPlugins() {
		const onCommentClick = this.options.onCommentClick;
		if (!onCommentClick) return [];

		return [
			new Plugin({
				key: commentClickPluginKey,
				props: {
					handleClick(_view, _pos, event) {
						const target = event.target;
						if (!(target instanceof HTMLElement)) return false;

						const highlight = target.closest('.editor-comment-highlight');
						if (!highlight) return false;

						const commentId = highlight.getAttribute('data-comment-id');
						if (!commentId) return false;

						onCommentClick(commentId);
						return false;
					},
				},
			}),
		];
	},
});
