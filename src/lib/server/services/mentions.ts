import { and, eq, inArray } from 'drizzle-orm';
import { users } from '#lib/server/db/schema/index.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Prefix the editor's suggestion list puts on a user mention (`mentions-suggest.ts`). */
const USER_MENTION_PREFIX = 'user:';

/**
 * Traverses a ProseMirror/TipTap JSON document tree and collects all user
 * mention IDs. A user mention carries `user:<uuid>` (editor) or a bare uuid
 * (comments, older content). Document-mentions are skipped (they use the
 * `doc:<uuid>` prefix).
 */
export function extractMentionUserIds(content: unknown): Set<string> {
	const ids = new Set<string>();
	if (!content || typeof content !== 'object') return ids;

	const stack: unknown[] = [content];
	while (stack.length > 0) {
		const node = stack.pop();
		if (!node || typeof node !== 'object') continue;

		const n = node as Record<string, unknown>;
		if (n.type === 'mention' && n.attrs && typeof n.attrs === 'object') {
			const attrs = n.attrs as Record<string, unknown>;
			const raw = typeof attrs.id === 'string' ? attrs.id : null;
			const id = raw?.startsWith(USER_MENTION_PREFIX)
				? raw.slice(USER_MENTION_PREFIX.length)
				: raw;
			if (id && UUID_REGEX.test(id)) ids.add(id);
		}

		const content = n.content;
		if (Array.isArray(content)) {
			for (const child of content) stack.push(child);
		}
	}

	return ids;
}

/**
 * Returns user IDs mentioned in `next` but not in `prev`, filtered to members
 * of `teamId` and excluding `excludeUserId` (the actor, typically).
 *
 * Accepts content in any form that can be JSON-walked: object, array, or
 * JSON-stringified content.
 */
export async function resolveNewMentions(
	db: Db,
	teamId: string,
	excludeUserId: string,
	prev: unknown,
	next: unknown
): Promise<{ userId: string; name: string | null; email: string }[]> {
	const prevContent = typeof prev === 'string' ? safeParse(prev) : prev;
	const nextContent = typeof next === 'string' ? safeParse(next) : next;

	const prevIds = extractMentionUserIds(prevContent);
	const nextIds = extractMentionUserIds(nextContent);

	const added: string[] = [];
	for (const id of nextIds) {
		if (!prevIds.has(id) && id !== excludeUserId) added.push(id);
	}
	if (added.length === 0) return [];

	return db
		.select({ userId: users.id, name: users.name, email: users.email })
		.from(users)
		.where(and(eq(users.teamId, teamId), inArray(users.id, added)));
}

function safeParse(input: string): unknown {
	try {
		return JSON.parse(input);
	} catch {
		return null;
	}
}
