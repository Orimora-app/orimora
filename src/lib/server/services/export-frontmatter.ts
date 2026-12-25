/**
 * The YAML head of an exported Markdown file. One writer for every export
 * path, so they carry the same fields in the same order.
 */
export interface ExportFrontmatterInput {
	title: string;
	id: string;
	/** Name of the collection; left out where the file already sits in its folder. */
	collection?: string | null;
	createdAt: Date;
	updatedAt: Date;
	publishedAt: Date | null;
	/** When the content was last confirmed or changed by its responsible person. */
	verifiedAt: Date;
}

const quoted = (value: string): string => `"${value.replace(/"/g, '\\"')}"`;

/** The frontmatter block including its closing `---`, without a trailing newline. */
export function exportFrontmatter(doc: ExportFrontmatterInput): string {
	return [
		'---',
		`title: ${quoted(doc.title)}`,
		`id: ${doc.id}`,
		doc.collection ? `collection: ${quoted(doc.collection)}` : null,
		`created: ${doc.createdAt.toISOString()}`,
		`updated: ${doc.updatedAt.toISOString()}`,
		doc.publishedAt ? `published: ${doc.publishedAt.toISOString()}` : null,
		`verified: ${doc.verifiedAt.toISOString()}`,
		'---',
	]
		.filter((line): line is string => line !== null)
		.join('\n');
}
