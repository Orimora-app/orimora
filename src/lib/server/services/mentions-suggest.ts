import { and, eq, or, ilike, isNull, desc } from 'drizzle-orm';
import { users, documents } from '#lib/server/db/schema/index.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { resolveDocumentReadFilter, type ReadAccessContext } from './access-control';
export interface MentionSuggestItem {
	id: string;
	label: string;
	sublabel: string;
	kind: 'user' | 'document';
}

/**
 * Returns team members and document titles matching the query (for @-mentions).
 */
export async function suggestMentionItems(
	db: Db,
	teamId: string,
	query: string,
	limit = 12,
	access?: ReadAccessContext
): Promise<MentionSuggestItem[]> {
	const q = query.trim();
	if (q.length < 1) return [];

	const pattern = `%${q}%`;

	const userRows = await db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(
			and(
				eq(users.teamId, teamId),
				or(ilike(users.name, pattern), ilike(users.email, pattern))
			)
		)
		.limit(limit);

	// A3-H-13: do not suggest restricted-collection document titles the actor
	// cannot read (the user branch above is unaffected).
	const accessFilter = await resolveDocumentReadFilter(db, access);
	const docRows = await db
		.select({ id: documents.id, title: documents.title })
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				ilike(documents.title, pattern),
				accessFilter
			)
		)
		.orderBy(desc(documents.updatedAt))
		.limit(limit);

	const items: MentionSuggestItem[] = [];

	for (const u of userRows) {
		items.push({
			id: `user:${u.id}`,
			label: (u.name?.trim() || u.email) ?? 'User',
			sublabel: 'Member',
			kind: 'user',
		});
	}

	for (const d of docRows) {
		items.push({
			id: `doc:${d.id}`,
			label: d.title?.trim() || 'Untitled',
			sublabel: 'Document',
			kind: 'document',
		});
	}

	const seen = new Set<string>();
	const out: MentionSuggestItem[] = [];
	for (const it of items) {
		if (seen.has(it.id)) continue;
		seen.add(it.id);
		out.push(it);
		if (out.length >= limit) break;
	}
	return out;
}
