import { eq, and, asc, sql, inArray, notExists, exists, or, isNull } from 'drizzle-orm';
import {
	tags,
	documentTags,
	collectionTags,
	users,
	tagPermissions,
} from '#lib/server/db/schema/index.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { AccessDeniedError, assertResourceAccess, type ServiceActor } from './access-control';
import { assertTagAccess } from './tag-permissions';
import { getUserGroupIds } from './groups';
/**
 * Lists ALL tags for a team, including restricted ones — bypasses
 * per-tag ACL. Use only for admin/reporting/migration paths or when
 * the caller is already a `tag.manage_permissions` holder.
 *
 * **User-facing surfaces MUST use `listVisibleTags` instead** — see
 * F-03-033: this function leaks restricted-tag *names* (e.g. an
 * internal codename like `acme-q4-acquisition`) to every team
 * member, even those who cannot read the tagged documents.
 */
export async function listTags(db: Db, teamId: string) {
	return db
		.select({
			id: tags.id,
			name: tags.name,
			color: tags.color,
			teamId: tags.teamId,
			createdAt: tags.createdAt,
			documentCount: sql<number>`cast(count(${documentTags.tagId}) as int)`,
		})
		.from(tags)
		.leftJoin(documentTags, eq(tags.id, documentTags.tagId))
		.where(eq(tags.teamId, teamId))
		.groupBy(tags.id, tags.name, tags.color, tags.teamId, tags.createdAt)
		.orderBy(asc(tags.name));
}

/**
 * User-facing tag list with per-tag ACL filtering (closes F-03-033).
 *
 * A tag is visible to an actor when ANY of the following holds:
 *
 *   1. System admin (full bypass — team-isolation still enforced).
 *   2. Actor holds the team-wide `tag.manage_permissions` cap
 *      (tag-admin bypass, mirrors `assertTagAccess` step 5).
 *   3. The tag has **no** ACL entries at all → "public team tag".
 *   4. The tag has a direct `(tagId, userId)` ACL row for the actor.
 *   5. The tag has a `(tagId, groupId)` ACL row for any group the
 *      actor belongs to.
 *
 * Implemented as a single SQL query with three correlated subqueries
 * (`NOT EXISTS` + `EXISTS` × 2). No N+1, no post-fetch filter — the
 * unauthorized tags never leave the database.
 *
 * `documentCount` is preserved (semantics identical to `listTags`)
 * so the existing UI consumer (`+layout.server.ts` → sidebar tag
 * tiles) keeps working. For restricted-mode API-key callers (MCP
 * with a `documentIds` allow-list) use `listTagsForDocuments` —
 * which is already scope-aware in a different way and is unaffected
 * by this change.
 */
export async function listVisibleTags(db: Db, actor: ServiceActor) {
	// Bypass: system admin or tag-permission admin → behave like
	// `listTags` (all tags incl. restricted) so the management/admin
	// UI keeps full visibility.
	if (actor.isSystemAdmin || actor.capabilities.has('tag.manage_permissions')) {
		return listTags(db, actor.teamId);
	}

	// Resolve actor's group memberships ONCE for the EXISTS subquery.
	// Empty list short-circuits to the "no group ACL" branch via the
	// `groupIds.length === 0` guard below — keeps the WHERE clause
	// SQL-valid (Drizzle would otherwise emit `IN ()`).
	const groupIds = await getUserGroupIds(db, actor.userId, actor.teamId);

	const publicTag = notExists(
		db
			.select({ exists: sql`1` })
			.from(tagPermissions)
			.where(eq(tagPermissions.tagId, tags.id))
	);

	const directUserAcl = exists(
		db
			.select({ exists: sql`1` })
			.from(tagPermissions)
			.where(
				and(
					eq(tagPermissions.tagId, tags.id),
					eq(tagPermissions.userId, actor.userId),
					isNull(tagPermissions.groupId)
				)
			)
	);

	const groupAcl =
		groupIds.length > 0
			? exists(
					db
						.select({ exists: sql`1` })
						.from(tagPermissions)
						.where(
							and(
								eq(tagPermissions.tagId, tags.id),
								inArray(tagPermissions.groupId, groupIds),
								isNull(tagPermissions.userId)
							)
						)
				)
			: undefined;

	const aclVisibility = groupAcl
		? or(publicTag, directUserAcl, groupAcl)
		: or(publicTag, directUserAcl);

	return db
		.select({
			id: tags.id,
			name: tags.name,
			color: tags.color,
			teamId: tags.teamId,
			createdAt: tags.createdAt,
			documentCount: sql<number>`cast(count(${documentTags.tagId}) as int)`,
		})
		.from(tags)
		.leftJoin(documentTags, eq(tags.id, documentTags.tagId))
		.where(and(eq(tags.teamId, actor.teamId), aclVisibility))
		.groupBy(tags.id, tags.name, tags.color, tags.teamId, tags.createdAt)
		.orderBy(asc(tags.name));
}

/**
 * Lists tags that appear on any of the given document IDs, with a
 * documentCount scoped to only those documents. Useful for restricted
 * API key views where not all team documents are visible.
 */
export async function listTagsForDocuments(
	db: Db,
	teamId: string,
	documentIds: string[]
): Promise<Array<{ id: string; name: string; color: string | null; documentCount: number }>> {
	if (documentIds.length === 0) return [];
	return db
		.select({
			id: tags.id,
			name: tags.name,
			color: tags.color,
			documentCount: sql<number>`cast(count(${documentTags.documentId}) as int)`,
		})
		.from(tags)
		.innerJoin(documentTags, eq(tags.id, documentTags.tagId))
		.where(and(eq(tags.teamId, teamId), inArray(documentTags.documentId, documentIds)))
		.groupBy(tags.id, tags.name, tags.color)
		.orderBy(asc(tags.name));
}

/**
 * Lists tags for a specific document.
 */
export async function listDocumentTags(db: Db, documentId: string, teamId: string) {
	return db
		.select({ id: tags.id, name: tags.name, color: tags.color, createdAt: tags.createdAt })
		.from(tags)
		.innerJoin(documentTags, eq(tags.id, documentTags.tagId))
		.where(and(eq(documentTags.documentId, documentId), eq(tags.teamId, teamId)))
		.orderBy(asc(tags.name));
}

/**
 * Creates a new tag. Returns the existing tag if name already exists for the
 * team (color is NOT updated in that case — idempotent name-collapse).
 *
 * ADR-0003 migration:
 * - Capability gate: `tag.create` (in the Members+ default set, excluded from
 *   Viewers). The route layer already enforces this; the service repeats it
 *   so script/MCP/test callers cannot bypass.
 * - System-admin actors skip the cap check.
 * - No per-tag ACL check: the tag does not exist yet, and the idempotent
 *   "return existing" branch returns a tag the actor was already entitled to
 *   reference (`tag.create` cap covers attaching by name).
 */
export async function createTag(db: Db, actor: ServiceActor, name: string, color?: string | null) {
	if (!actor.isSystemAdmin && !actor.capabilities.has('tag.create')) {
		throw new AccessDeniedError(
			'NO_CAPABILITY',
			{ kind: 'tag', id: 'new' },
			{ capability: 'tag.create' }
		);
	}

	const normalized = name.trim().toLowerCase();

	// A3-M-37: create-or-reuse via ON CONFLICT against `tags_name_team_id_unique`
	// instead of a racy select-then-insert (concurrent calls would 500 on the
	// unique violation). The loser of a race / a pre-existing tag returns nothing
	// from the insert → we re-select it (keeping its existing colour).
	const [created] = await db
		.insert(tags)
		.values({ name: normalized, teamId: actor.teamId, color: color ?? null })
		.onConflictDoNothing({ target: [tags.name, tags.teamId] })
		.returning();

	if (created) return created;

	const existing = await db
		.select()
		.from(tags)
		.where(and(eq(tags.teamId, actor.teamId), eq(tags.name, normalized)))
		.limit(1);
	return firstRowOrThrow(existing, 'createTag');
}

/**
 * Updates tag fields. Supports `name` and `color`.
 *
 * ADR-0003 migration:
 * - Pre-check via `assertTagAccess(write, capability: 'tag.manage')`:
 *   • cross-team / non-existent → throws `AccessDeniedError(NOT_FOUND)`
 *   • missing `tag.manage` cap → throws `AccessDeniedError(NO_CAPABILITY)`
 *   • restricted tag, actor lacks ACL grant → throws `AccessDeniedError(NO_PERMISSION)`
 *   • `tag.manage_permissions` holders bypass the ACL (team tag-admin)
 * - Returns `'duplicate'` if the new name collides with another team tag.
 *   The `null` legacy return is gone — `assertTagAccess` raises NOT_FOUND
 *   instead (no silent miss).
 */
export async function updateTag(
	db: Db,
	actor: ServiceActor,
	id: string,
	updates: { name?: string; color: string | null }
): Promise<typeof tags.$inferSelect | 'duplicate'> {
	await assertTagAccess(db, actor, id, 'write', { capability: 'tag.manage' });

	const normalizedName = updates.name?.trim().toLowerCase();

	if (normalizedName) {
		const [conflict] = await db
			.select({ id: tags.id })
			.from(tags)
			.where(and(eq(tags.teamId, actor.teamId), eq(tags.name, normalizedName)))
			.limit(1);

		if (conflict && conflict.id !== id) return 'duplicate';
	}

	const [row] = await db
		.update(tags)
		.set({
			...(normalizedName ? { name: normalizedName } : {}),
			color: updates.color,
		})
		.where(and(eq(tags.id, id), eq(tags.teamId, actor.teamId)))
		.returning();

	// `assertTagAccess` already verified existence; an empty UPDATE here would
	// indicate a TOCTOU race (tag deleted between assert and update) — bubble
	// up as NOT_FOUND so the caller maps it to 404 consistently.
	if (!row) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'tag', id });
	}

	return row;
}

/**
 * Deletes a tag and all its document/collection associations
 * (cascade-deleted via FK).
 *
 * ADR-0003 migration (closes F-03-028b):
 * - Pre-check via `assertTagAccess(admin, capability: 'tag.manage')`:
 *   • cross-team → NOT_FOUND
 *   • missing `tag.manage` cap → NO_CAPABILITY
 *   • restricted tag, actor lacks `admin`-level ACL grant → NO_PERMISSION
 *   • `tag.manage_permissions` holders bypass the ACL (team tag-admin)
 * - The `admin` requirement (vs. `write` on update) reflects the
 *   irreversibility: a delete cascades into `documentTags`/`collectionTags`
 *   and cannot be undone, so even users with `read_write` on a restricted
 *   tag must escalate via the tag-admin cap to delete it.
 */
export async function deleteTag(db: Db, actor: ServiceActor, id: string) {
	await assertTagAccess(db, actor, id, 'admin', { capability: 'tag.manage' });

	const [deleted] = await db
		.delete(tags)
		.where(and(eq(tags.id, id), eq(tags.teamId, actor.teamId)))
		.returning({ id: tags.id });

	// `assertTagAccess` already verified existence + team isolation; a missing
	// row here means the tag was deleted concurrently. Surface as NOT_FOUND
	// so the caller maps it to 404.
	if (!deleted) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'tag', id });
	}

	return deleted;
}

/**
 * Adds a tag to a document. Idempotent — no error if already assigned.
 *
 * ADR-0003 migration: requires write-access on BOTH sides.
 * - Tag side: `assertTagAccess(write, capability: 'tag.use')` — restricted
 *   tags require `read_write+` ACL or the `tag.manage_permissions` bypass.
 * - Document side: `assertResourceAccess(write, capability: 'document.create')`
 *   — owner-bypass + ACL via the standard helper.
 *
 * Both checks raise `AccessDeniedError` with structured codes; the route
 * maps them to 403/404 via `mapAccessDeniedError`.
 */
export async function addTagToDocument(
	db: Db,
	actor: ServiceActor,
	documentId: string,
	tagId: string
) {
	await assertTagAccess(db, actor, tagId, 'write', { capability: 'tag.use' });
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
		capability: 'document.create',
	});

	await db.insert(documentTags).values({ documentId, tagId }).onConflictDoNothing();

	return { documentId, tagId };
}

/**
 * Removes a tag from a document.
 *
 * ADR-0003 migration (closes the previously-undetected route gap: pre-fix
 * `documents.removeTag` was gated on `requireAuth` only — any signed-in user
 * could detach any tag from any document, sidestepping both the document
 * write-permission and any tag ACL).
 *
 * Same dual-check semantics as `addTagToDocument`: write on the tag (so a
 * read-only ACL holder cannot strip the tag away from documents that may
 * still need it) AND write on the document (so non-collaborators cannot
 * mutate document tag-state).
 *
 * Returns `null` only when the (document, tag)-pair does not exist —
 * idempotent removal. Cross-team/missing-resource errors throw via the
 * pre-checks instead.
 */
export async function removeTagFromDocument(
	db: Db,
	actor: ServiceActor,
	documentId: string,
	tagId: string
) {
	await assertTagAccess(db, actor, tagId, 'write', { capability: 'tag.use' });
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
		capability: 'document.create',
	});

	const [removed] = await db
		.delete(documentTags)
		.where(and(eq(documentTags.documentId, documentId), eq(documentTags.tagId, tagId)))
		.returning();

	return removed ?? null;
}

/** Max length for a tag name set via the flat-name API path. */
const MAX_TAG_NAME_LENGTH = 64;

export interface SetDocumentTagsResult {
	/** Final tag names on the document (sorted), incl. any pre-existing restricted ones. */
	tags: string[];
	/** Names skipped because they matched an existing RESTRICTED tag (never API-attached). */
	skippedRestricted: string[];
}

/**
 * Sets a document's tags from a flat list of names (v1 API / Obsidian push).
 *
 * Create-or-reuse by normalized (trim + lowercase) name, team-scoped. This is a
 * REPLACE over the document's **unrestricted** tags only: unrestricted tags not
 * in `names` are detached; existing **restricted** tags (those carrying a
 * `tag_permissions` ACL) are NEVER touched here — neither attached (a name
 * matching one is skipped + reported) nor detached (they are governed through
 * the UI path). Authorization is the caller's responsibility — the v1 endpoint
 * already gates on write scope + document write access.
 */
export async function setDocumentTagsByName(
	db: Db,
	teamId: string,
	documentId: string,
	names: string[]
): Promise<SetDocumentTagsResult> {
	const normalized = Array.from(
		new Set(
			names
				.map((n) => n.trim().toLowerCase())
				.filter((n) => n.length > 0 && n.length <= MAX_TAG_NAME_LENGTH)
		)
	);

	// Tags currently on the document.
	const current = await db
		.select({ id: tags.id, name: tags.name })
		.from(documentTags)
		.innerJoin(tags, eq(documentTags.tagId, tags.id))
		.where(eq(documentTags.documentId, documentId));

	// Restricted tag ids in this team (a tag is restricted iff it has any ACL row).
	const restrictedIds = new Set(
		(
			await db
				.select({ tagId: tagPermissions.tagId })
				.from(tagPermissions)
				.where(eq(tagPermissions.teamId, teamId))
		).map((r) => r.tagId)
	);

	// Resolve target (create-or-reuse), skipping names that hit a restricted tag.
	const skippedRestricted: string[] = [];
	const targetIds = new Set<string>();
	for (const name of normalized) {
		// A3-M-37: create-or-reuse via ON CONFLICT (same anti-pattern as createTag).
		// A freshly-inserted tag is by definition new → never restricted; only a
		// pre-existing tag (the conflict path) is subject to the restricted gate.
		const [createdTag] = await db
			.insert(tags)
			.values({ name, teamId, color: null })
			.onConflictDoNothing({ target: [tags.name, tags.teamId] })
			.returning({ id: tags.id });
		if (createdTag) {
			targetIds.add(createdTag.id);
			continue;
		}
		const [existing] = await db
			.select({ id: tags.id })
			.from(tags)
			.where(and(eq(tags.teamId, teamId), eq(tags.name, name)))
			.limit(1);
		if (!existing) continue; // unreachable after a conflict, but fail-safe
		if (restrictedIds.has(existing.id)) {
			skippedRestricted.push(name);
			continue;
		}
		targetIds.add(existing.id);
	}

	// Delta over UNRESTRICTED current tags only.
	const currentUnrestricted = current.filter((t) => !restrictedIds.has(t.id));
	const currentIds = new Set(currentUnrestricted.map((t) => t.id));
	const toAdd = [...targetIds].filter((id) => !currentIds.has(id));
	const toRemove = currentUnrestricted.filter((t) => !targetIds.has(t.id)).map((t) => t.id);

	if (toAdd.length > 0) {
		await db
			.insert(documentTags)
			.values(toAdd.map((tagId) => ({ documentId, tagId })))
			.onConflictDoNothing();
	}
	if (toRemove.length > 0) {
		await db
			.delete(documentTags)
			.where(
				and(eq(documentTags.documentId, documentId), inArray(documentTags.tagId, toRemove))
			);
	}

	// Return UNRESTRICTED tag names only (consistent with listTagNamesByDocument
	// + the no-leak contract): restricted tags still on the doc stay Orimora-side.
	const finalRows = await db
		.select({ id: tags.id, name: tags.name })
		.from(documentTags)
		.innerJoin(tags, eq(documentTags.tagId, tags.id))
		.where(eq(documentTags.documentId, documentId));
	return {
		tags: finalRows
			.filter((r) => !restrictedIds.has(r.id))
			.map((r) => r.name)
			.sort(),
		skippedRestricted,
	};
}

/**
 * Returns a per-document map of tag names for a batch of documents (one query).
 * Used to embed `tags` in v1 list responses without an N+1.
 */
export async function listTagNamesByDocument(
	db: Db,
	teamId: string,
	documentIds: string[]
): Promise<Map<string, string[]>> {
	const map = new Map<string, string[]>();
	if (documentIds.length === 0) return map;
	// Exclude restricted tags (those carrying a tag_permissions ACL): this map
	// feeds the public v1 API responses + the Obsidian round-trip, and restricted
	// tag names must not leak to read-scope keys / synced vault files (F-03-033).
	// Consistent with setDocumentTagsByName, which also never touches restricted tags.
	const rows = await db
		.select({ documentId: documentTags.documentId, name: tags.name })
		.from(documentTags)
		.innerJoin(tags, eq(documentTags.tagId, tags.id))
		.where(
			and(
				eq(tags.teamId, teamId),
				inArray(documentTags.documentId, documentIds),
				notExists(
					db
						.select({ one: sql`1` })
						.from(tagPermissions)
						.where(eq(tagPermissions.tagId, tags.id))
				)
			)
		)
		.orderBy(asc(tags.name));
	for (const r of rows) {
		const list = map.get(r.documentId);
		if (list) list.push(r.name);
		else map.set(r.documentId, [r.name]);
	}
	return map;
}

/**
 * Toggles a tag in the user's pinned tag list (stored in users.preferences.tagFavorites).
 * Returns the updated array of pinned tag IDs.
 */
export async function toggleTagFavorite(
	db: Db,
	userId: string,
	teamId: string,
	tagId: string
): Promise<string[]> {
	const [row] = await db
		.select({ preferences: users.preferences })
		.from(users)
		.where(and(eq(users.id, userId), eq(users.teamId, teamId)))
		.limit(1);

	const prefs =
		row?.preferences && typeof row.preferences === 'object' && !Array.isArray(row.preferences)
			? (row.preferences as Record<string, unknown>)
			: {};

	const current = Array.isArray(prefs.tagFavorites)
		? (prefs.tagFavorites as string[]).filter((id) => typeof id === 'string')
		: [];

	const next = current.includes(tagId)
		? current.filter((id) => id !== tagId)
		: [...current, tagId];

	await userRepository.update(
		db,
		{ id: userId, teamId },
		{ preferences: { ...prefs, tagFavorites: next } }
	);

	return next;
}

/**
 * Lists tags for a specific collection.
 */
export async function listCollectionTags(db: Db, collectionId: string, teamId: string) {
	return db
		.select({ id: tags.id, name: tags.name, color: tags.color, createdAt: tags.createdAt })
		.from(tags)
		.innerJoin(collectionTags, eq(tags.id, collectionTags.tagId))
		.where(and(eq(collectionTags.collectionId, collectionId), eq(tags.teamId, teamId)))
		.orderBy(asc(tags.name));
}

/**
 * Loads collection-tag associations for ALL collections of a team in one query.
 * Use this in the layout loader instead of calling `listCollectionTags` once per collection.
 *
 * Returns rows grouped-ready: caller maps collectionId → tag list.
 */
export async function listAllCollectionTagsForTeam(
	db: Db,
	teamId: string
): Promise<Array<{ collectionId: string; id: string; name: string; color: string | null }>> {
	return db
		.select({
			collectionId: collectionTags.collectionId,
			id: tags.id,
			name: tags.name,
			color: tags.color,
		})
		.from(collectionTags)
		.innerJoin(tags, eq(collectionTags.tagId, tags.id))
		.where(eq(tags.teamId, teamId))
		.orderBy(asc(tags.name));
}

/**
 * Sets collection tags by replacing the current set with the given tag names.
 * Creates new tags as needed.
 *
 * ADR-0003 migration:
 *
 *   1. Collection write-permission via `assertResourceAccess`.
 *   2. For every existing target tag (matched by name): `assertTagAccess(write,
 *      capability: 'tag.use')` — restricted tags can only be attached by
 *      ACL holders or `tag.manage_permissions` admins.
 *   3. New tag names that don't yet exist require `tag.create` (mirrors
 *      `createTag`).
 *   4. Tags currently attached but no longer in the new list are *detached*
 *      (cascade via DELETE collection_tags). The pre-fix code allowed any
 *      collection editor to silently strip restricted tags — we now require
 *      the same `assertTagAccess(write, …)` for each currently-attached tag,
 *      so a collection editor without ACL on a restricted tag cannot remove
 *      it from the collection.
 *
 * The whole replace operation runs inside `db.transaction` so a per-tag
 * permission failure rolls back any partially applied changes.
 */
export async function setCollectionTags(
	db: Db,
	actor: ServiceActor,
	collectionId: string,
	tagNames: string[]
): Promise<void> {
	// Collection write-permission via ACL/owner-bypass — no capability gate
	// here because tag-attachment is a per-collection editorial action; the
	// caller must already be in `read_write+` on the collection (or its
	// owner). Cap-side gating happens on the per-tag check below.
	await assertResourceAccess(db, actor, { kind: 'collection', id: collectionId }, 'write');

	const normalizedNames = [
		...new Set(tagNames.map((n) => n.trim().toLowerCase()).filter(Boolean)),
	];

	await db.transaction(async (tx) => {
		// Snapshot current attachments — every tag we are about to detach
		// must pass an ACL write-check just like every tag we attach.
		const currentRows = await tx
			.select({ tagId: collectionTags.tagId })
			.from(collectionTags)
			.where(eq(collectionTags.collectionId, collectionId));
		const currentTagIds = new Set(currentRows.map((r) => r.tagId));

		// Resolve target name → id (existing) and identify names to create.
		const existingTargetTags =
			normalizedNames.length > 0
				? await tx
						.select({ id: tags.id, name: tags.name })
						.from(tags)
						.where(
							and(eq(tags.teamId, actor.teamId), inArray(tags.name, normalizedNames))
						)
				: [];
		const existingByName = new Map(existingTargetTags.map((t) => [t.name, t.id]));
		const missingNames = normalizedNames.filter((n) => !existingByName.has(n));

		// Tags that will be detached (in current set but not in new set).
		const targetTagIds = new Set(existingTargetTags.map((t) => t.id));
		const toDetach = [...currentTagIds].filter((id) => !targetTagIds.has(id));

		// Tags that will be attached (in new set, were already in current set
		// or about-to-be-created). Permission-wise the new attachments need
		// the same write-check.
		const toAttach = existingTargetTags.filter((t) => !currentTagIds.has(t.id));

		// Permission gates — all per-tag ACL pre-checks BEFORE any mutation.
		for (const tagId of toDetach) {
			await assertTagAccess(tx, actor, tagId, 'write', { capability: 'tag.use' });
		}
		for (const t of toAttach) {
			await assertTagAccess(tx, actor, t.id, 'write', { capability: 'tag.use' });
		}
		if (missingNames.length > 0) {
			if (!actor.isSystemAdmin && !actor.capabilities.has('tag.create')) {
				throw new AccessDeniedError(
					'NO_CAPABILITY',
					{ kind: 'tag', id: 'new' },
					{ capability: 'tag.create' }
				);
			}
			const created = await tx
				.insert(tags)
				.values(missingNames.map((name) => ({ name, teamId: actor.teamId })))
				.returning({ id: tags.id, name: tags.name });
			for (const t of created) existingByName.set(t.name, t.id);
		}

		// Apply: detach removed, then re-insert the full target set.
		await tx.delete(collectionTags).where(eq(collectionTags.collectionId, collectionId));

		const tagIds = normalizedNames.map((n) => existingByName.get(n)!).filter(Boolean);
		if (tagIds.length > 0) {
			await tx
				.insert(collectionTags)
				.values(tagIds.map((tagId) => ({ collectionId, tagId })))
				.onConflictDoNothing();
		}
	});
}
