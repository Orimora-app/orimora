/**
 * Server-safe ProseMirror schema derived from TipTap extensions.
 *
 * This module contains ONLY schema-defining extensions (nodes + marks).
 * Browser-only plugins (Placeholder, Focus, CharacterCount, SlashCommands,
 * image-upload plugin, Markdown clipboard handler, etc.) are excluded.
 *
 * Used by:
 * - Hocuspocus Database.fetch() to convert document JSON → Yjs state
 * - Any future server-side content processing (export, search indexing, etc.)
 */

import { getSchema, type Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import { Mathematics } from '@tiptap/extension-mathematics';
import { Mention } from '@tiptap/extension-mention';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { HeadingId } from './components/editor/heading-id';
import { FootnoteExtension } from './components/editor/footnote-extension';
import { common, createLowlight } from 'lowlight';
import { Callout } from './components/editor/callout';
import { BlockEmbed } from './components/editor/block-embed';
import { LinkCard } from './components/editor/link-card';
import { MermaidBlock } from './components/editor/mermaid-block';
import { CommentMark } from './components/editor/comment-mark';
import type { Schema } from '@tiptap/pm/model';

const lowlight = createLowlight(common);

function buildSchemaExtensions(): Extensions {
	return [
		StarterKit.configure({
			codeBlock: false,
			link: false,
			underline: false,
			undoRedo: false,
		}),
		Underline,
		// Schema parity with the editor (extensions.ts) and the Markdown
		// round-trip schema (utils/markdown.ts). Missing entries made
		// `nodeFromJSON` throw for documents using them, which broke the
		// Body-Command Port and the collab initial-state build.
		Highlight,
		Subscript,
		Superscript,
		HeadingId,
		FootnoteExtension,
		TaskList,
		TaskItem.configure({ nested: true }),
		CodeBlockLowlight.configure({ lowlight }),
		Link.configure({ openOnClick: false }),
		Table.configure({ resizable: true, allowTableNodeSelection: true }),
		TableRow,
		TableHeader,
		TableCell,
		Image.configure({ allowBase64: false }),
		Mathematics,
		Mention,
		Callout,
		BlockEmbed,
		LinkCard,
		MermaidBlock,
		CommentMark,
	];
}

let cachedSchema: Schema | null = null;

/**
 * Returns a ProseMirror Schema matching the editor's node/mark types.
 * Safe to call in server context (no DOM/browser dependencies).
 * Result is cached — the schema never changes at runtime.
 */
export function getEditorSchema(): Schema {
	if (!cachedSchema) {
		cachedSchema = getSchema(buildSchemaExtensions());
	}
	return cachedSchema;
}
