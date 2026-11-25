import type { PageServerLoad } from './$types';
import { searchDocuments, type SearchOptions } from '#lib/server/services/search.ts';
import { requirePageUser } from '#lib/server/api-helpers.ts';
import { collections, tags } from '#lib/server/db/schema/index.ts';
import { eq, asc, and, isNull } from 'drizzle-orm';

export const load: PageServerLoad = async ({ url, locals }) => {
	const user = requirePageUser(locals, url);
	const query = url.searchParams.get('q') ?? '';
	// Multi-tag AND filter via repeated `?tag=a&tag=b` params (a single `?tag=a`
	// still works — getAll returns a one-element array). Deduped, blanks dropped.
	const tagNames = [
		...new Set(
			url.searchParams
				.getAll('tag')
				.map((t) => t.trim())
				.filter(Boolean)
		),
	];
	const collectionId = url.searchParams.get('collectionId') ?? undefined;
	const statusParam = url.searchParams.get('status');
	const status: SearchOptions['status'] =
		statusParam === 'published' || statusParam === 'draft' ? statusParam : undefined;

	const teamId = user.teamId;
	const db = locals.db;

	const [results, allCollections, allTags] = await Promise.all([
		searchDocuments(db, teamId, query, {
			tagNames,
			collectionId,
			status,
			access: { userId: user.id, teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		}),
		db
			.select({ id: collections.id, name: collections.name, icon: collections.icon })
			.from(collections)
			.where(and(eq(collections.teamId, teamId), isNull(collections.deletedAt)))
			.orderBy(asc(collections.name)),
		db
			.select({ id: tags.id, name: tags.name, color: tags.color })
			.from(tags)
			.where(eq(tags.teamId, teamId))
			.orderBy(asc(tags.name)),
	]);

	return {
		query,
		tagNames,
		collectionId: collectionId ?? null,
		status: status ?? null,
		results,
		collections: allCollections,
		tags: allTags,
	};
};
