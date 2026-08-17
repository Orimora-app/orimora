import { Extension, generateJSON } from '@tiptap/core';
import type { Editor, Extensions } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { logger } from '$lib/logger';

type MarkdownEditorStorage = {
	markdown?: {
		parser: {
			parse: (content: string, options?: { inline?: boolean }) => string;
		};
	};
};

function resolvedEditorExtensions(editor: Editor): Extensions {
	return (editor as unknown as { extensionManager: { extensions: Extensions } }).extensionManager
		.extensions;
}

const ALLOWED_IMAGE_TYPES = new Set([
	'image/jpeg',
	'image/png',
	'image/gif',
	'image/webp',
	'image/avif',
	// Server sanitises SVGs (DOMPurify) before persisting — see attachments.ts.
	'image/svg+xml',
]);

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.svg']);

function isImageFile(file: File): boolean {
	if (ALLOWED_IMAGE_TYPES.has(file.type)) return true;
	const ext = file.name.toLowerCase().split('.').pop();
	return ext ? IMAGE_EXTENSIONS.has(`.${ext}`) : false;
}

/** Upload a File to the server and return the public URL. */
async function uploadFile(file: File, documentId: string | null): Promise<string> {
	const form = new FormData();
	form.append('file', file);
	if (documentId) form.append('documentId', documentId);

	const res = await fetch('/api/attachments.upload', { method: 'POST', body: form });
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		throw new Error(body.error ?? `Upload failed (HTTP ${res.status})`);
	}
	const json = (await res.json()) as { data: { url: string } };
	return json.data.url;
}

function isMarkdownFilename(name: string): boolean {
	const n = name.toLowerCase();
	return n.endsWith('.md') || n.endsWith('.markdown') || n.endsWith('.mdown');
}

/** Unwrap `generateJSON` doc wrapper so `insertContent` receives valid fragment JSON. */
function contentJsonForInsert(parsed: object): object | object[] {
	const root = parsed as { type?: string; content?: object[] };
	if (root?.type === 'doc' && Array.isArray(root.content)) {
		return root.content;
	}
	return parsed;
}

/**
 * Insert Markdown from a dropped file as TipTap JSON at the drop coordinates.
 */
export async function insertMarkdownFromFile(
	editor: Editor,
	view: EditorView,
	event: DragEvent,
	file: File
): Promise<void> {
	const text = await file.text();
	const mdStorage = (editor.storage as MarkdownEditorStorage).markdown;
	if (!mdStorage?.parser) {
		logger.error('[image-upload] Markdown extension missing; cannot parse .md file drop');
		return;
	}
	// Same pipeline as paste: markdown-it (extension) → HTML → ProseMirror JSON for *this* schema.
	const html = mdStorage.parser.parse(text);
	const docJson = generateJSON(html, resolvedEditorExtensions(editor)) as object;
	const payload = contentJsonForInsert(docJson);

	const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
	const pos = coords?.pos;

	const chain = editor.chain().focus();
	if (pos != null && pos >= 0 && pos <= editor.state.doc.content.size) {
		chain.insertContentAt(pos, payload).run();
	} else {
		chain.insertContent(payload).run();
	}
}

/** Insert placeholder → upload → swap URL atomically in the editor. */
export async function insertImageFromFile(
	editor: Editor,
	file: File,
	documentId: string | null
): Promise<void> {
	const objectUrl = URL.createObjectURL(file);
	editor.chain().focus().setImage({ src: objectUrl, alt: file.name }).run();

	try {
		const url = await uploadFile(file, documentId);
		const { tr, doc } = editor.state;
		doc.descendants((node, pos) => {
			if (node.type.name === 'image' && node.attrs.src === objectUrl) {
				tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: url });
			}
		});
		if (tr.docChanged) editor.view.dispatch(tr);
	} catch (err) {
		const { tr, doc } = editor.state;
		doc.descendants((node, pos) => {
			if (node.type.name === 'image' && node.attrs.src === objectUrl) {
				tr.delete(pos, pos + node.nodeSize);
			}
		});
		if (tr.docChanged) editor.view.dispatch(tr);
		logger.error('[image-upload] Upload failed', { err });
	} finally {
		URL.revokeObjectURL(objectUrl);
	}
}

/**
 * Standalone extension that adds drag-drop and clipboard-paste image upload.
 * Works alongside @tiptap/extension-image (must be registered separately).
 *
 * documentId is captured at creation time via the factory function.
 */
export function createImageUploadExtension(documentId: string | null) {
	return Extension.create({
		name: 'imageUpload',
		/** Run before many built-ins so file drop is not swallowed. */
		priority: 1100,

		addProseMirrorPlugins() {
			const { editor } = this;

			return [
				new Plugin({
					key: new PluginKey('imageUploadDnD'),
					props: {
						handleDOMEvents: {
							// Browsers only fire `drop` reliably if `dragover` is prevented.
							dragover(_view, event) {
								const dt = event.dataTransfer;
								if (!dt?.types?.includes('Files')) return false;
								event.preventDefault();
								dt.dropEffect = 'copy';
								return true;
							},
							drop(view, event) {
								const all = Array.from(event.dataTransfer?.files ?? []);
								const mdFiles = all.filter((f) => isMarkdownFilename(f.name));
								const imageFiles = all.filter((f) => isImageFile(f));
								if (mdFiles.length === 0 && imageFiles.length === 0) return false;
								event.preventDefault();
								for (const f of mdFiles) {
									void insertMarkdownFromFile(editor, view, event, f).catch(
										(err) => {
											logger.error('[image-upload] Markdown drop failed', {
												err,
											});
										}
									);
								}
								for (const f of imageFiles) {
									void insertImageFromFile(editor, f, documentId);
								}
								return true;
							},
							paste(_view, event) {
								const items = Array.from(event.clipboardData?.items ?? []);
								const imageFiles = items
									.filter(
										(item) =>
											ALLOWED_IMAGE_TYPES.has(item.type) ||
											item.type.startsWith('image/')
									)
									.map((item) => item.getAsFile())
									.filter((f): f is File => f !== null);

								if (imageFiles.length === 0) return false;
								event.preventDefault();
								imageFiles.forEach((file) =>
									insertImageFromFile(editor, file, documentId)
								);
								return true;
							},
						},
					},
				}),
			];
		},
	});
}
