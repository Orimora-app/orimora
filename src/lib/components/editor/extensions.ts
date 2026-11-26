import * as m from '#lib/paraglide/messages.js';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { Markdown } from 'tiptap-markdown';
import { common, createLowlight } from 'lowlight';
import Image from '@tiptap/extension-image';
import { Callout } from './callout';
import { BlockEmbed } from './block-embed';
import { MermaidBlock } from './mermaid-block';
import { MarkdownPaste } from './markdown-paste';
import { SlashCommands } from './slash-commands';
import { createImageUploadExtension } from './image-upload';
import { Mathematics } from '@tiptap/extension-mathematics';
import { CharacterCount } from '@tiptap/extension-character-count';
import { Typography } from '@tiptap/extension-typography';
import { Focus } from '@tiptap/extension-focus';
import { createMentionExtension } from './mention-extension';
import { CommentMark } from './comment-mark';
import { FootnoteExtension } from './footnote-extension';
import { HeadingId } from './heading-id';
import { BlockMove } from './block-move';
import { BlockActions } from './block-actions';
import { BlockDragHandle } from './block-drag-handle';
import { PasteSanitizer } from './paste-sanitizer';
import { YjsHistory } from './yjs-history';
import { MarkdownFuzzyLinks } from '#lib/utils/markdown-linkify.ts';
import type { Extensions } from '@tiptap/core';

const lowlight = createLowlight(common);

/** Emitted when a user clicks a KaTeX math node, so the app can open an edit dialog. */
export interface MathClickEvent {
	/** Inline (in-flow) vs. block (display) math — selects the right update command. */
	type: 'inline' | 'block';
	/** Document position of the clicked math node (passed back to update*Math). */
	pos: number;
	/** Current LaTeX source of the node. */
	latex: string;
}

export interface EditorExtensionsOptions {
	documentId?: string | null;
	/** When true, disables built-in history (Yjs provides its own undo manager). */
	collaboration?: boolean;
	/** Called when a user clicks on a comment highlight in the editor. */
	onCommentClick?: (commentId: string) => void;
	/** Called when a user clicks a math node, so the app can open the LaTeX editor. */
	onMathClick?: (event: MathClickEvent) => void;
}

/**
 * Returns the base extension list.
 * Pass documentId to enable image uploads associated with the document.
 * Set collaboration=true when using Yjs to disable the built-in history plugin.
 */
export function buildEditorExtensions(
	documentId: string | null = null,
	options?: Pick<EditorExtensionsOptions, 'collaboration' | 'onCommentClick' | 'onMathClick'>
): Extensions {
	const isCollab = options?.collaboration ?? false;

	return [
		PasteSanitizer,
		// UX-B: block-level Markdown pastes become real blocks (runs after the
		// sanitizer normalised the text; see markdown-paste.ts for the gate).
		MarkdownPaste,
		BlockMove,
		BlockActions,
		BlockDragHandle,
		StarterKit.configure({
			codeBlock: false,
			link: false,
			underline: false,
			undoRedo: isCollab ? false : undefined,
		}),
		Underline,
		// Editor node parity Tier 1 (inline marks) + Tier 2 (heading ids). Keep the
		// editor schema in lockstep with `serverExtensions` in utils/markdown.ts so
		// MCP/markdown round-trips don't drop these on first edit.
		Highlight,
		Subscript,
		Superscript,
		HeadingId,
		TaskList,
		TaskItem.configure({ nested: true }),
		CodeBlockLowlight.configure({ lowlight }),
		Link.configure({
			openOnClick: false,
			HTMLAttributes: { rel: 'noopener noreferrer nofollow' },
		}),
		Table.configure({ resizable: true, allowTableNodeSelection: true }),
		TableRow,
		TableHeader,
		TableCell,
		Image.configure({ allowBase64: false }),
		createImageUploadExtension(documentId),
		Markdown.configure({
			html: false,
			tightLists: true,
			tightListClass: 'tight',
			bulletListMarker: '-',
			linkify: true,
			breaks: false,
			transformCopiedText: true,
			transformPastedText: true,
		}),
		MarkdownFuzzyLinks,
		Typography,
		Focus.configure({
			className: 'has-block-focus',
			mode: 'deepest',
		}),
		CharacterCount.configure({
			limit: null,
		}),
		Placeholder.configure({
			placeholder: ({ node }) => {
				if (node.type.name === 'heading') {
					return m.editor_placeholder_heading();
				}
				return m.editor_placeholder_body();
			},
			showOnlyCurrent: true,
		}),
		Callout,
		BlockEmbed,
		MermaidBlock,
		Mathematics.configure({
			katexOptions: {
				throwOnError: false,
			},
			// Atom math nodes have no cursor inside them; a click opens the LaTeX
			// editor dialog (wired in Editor.svelte) instead of being a dead preview.
			inlineOptions: {
				onClick: (node, pos) =>
					options?.onMathClick?.({
						type: 'inline',
						pos,
						latex: String(node.attrs.latex ?? ''),
					}),
			},
			blockOptions: {
				onClick: (node, pos) =>
					options?.onMathClick?.({
						type: 'block',
						pos,
						latex: String(node.attrs.latex ?? ''),
					}),
			},
		}),
		createMentionExtension(),
		CommentMark.configure({
			onCommentClick: options?.onCommentClick,
		}),
		FootnoteExtension,
		SlashCommands,
		// Bridge Yjs undo manager to editor.commands.undo/redo so the toolbar
		// works in collab mode. In solo mode StarterKit's history extension
		// already owns these commands; YjsHistory is a no-op there because the
		// registry stays empty until createCollaborationConnection runs.
		...(isCollab ? [YjsHistory] : []),
	];
}

/** Convenience export for contexts where no documentId is needed */
export const editorExtensions = buildEditorExtensions(null);
