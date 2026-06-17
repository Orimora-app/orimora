/**
 * Canonical slug derivation from a human title. Shared by the Pull-API (and any
 * adapter that needs a URL-safe identifier) so every consumer keys on the same
 * value. Lives in utils — transport-agnostic and independent of the publishing
 * layer — so it survives the curated-channel removal.
 */
export function slugify(title: string): string {
	return (
		title
			.toLowerCase()
			.replace(/[^\w\s-]/g, '')
			.trim()
			.replace(/[\s_-]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'untitled'
	);
}
