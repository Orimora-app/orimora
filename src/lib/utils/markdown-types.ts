/**
 * Shared shapes for the Markdown parse/serialise pair. A separate module so
 * `markdown.ts` and `markdown-serializer.ts` can both use them without
 * importing each other.
 */

export interface ProseMirrorNode {
	type: string;
	content?: ProseMirrorNode[];
	text?: string;
	marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
	attrs?: Record<string, unknown>;
}

export interface TiptapToMarkdownOptions {
	/**
	 * Server origin (e.g. "https://app.orimora.com") used to rewrite relative
	 * attachment URLs (`/uploads/…`) to absolute URLs in the exported Markdown.
	 * Without this, images uploaded to the server produce broken links in any
	 * context outside the running Orimora instance.
	 *
	 * Leave undefined when serializing for in-memory use (search indexing, etc.)
	 * where absolute URLs are not required.
	 */
	baseUrl?: string;

	/**
	 * Optional callback to rewrite image `src` values before serialization.
	 * Takes priority over `baseUrl` when both are provided.
	 *
	 * Primary use-case: ZIP export, where each image is bundled as a file and
	 * the Markdown should reference it as `./images/{basename}` rather than an
	 * absolute URL.
	 *
	 * @example
	 * resolveSrc: (src) => src.startsWith('/uploads/')
	 *   ? `./images/${src.split('/').pop()}`
	 *   : src
	 */
	resolveSrc?: (src: string) => string;
}
