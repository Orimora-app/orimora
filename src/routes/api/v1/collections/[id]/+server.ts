/**
 * GET /api/v1/collections/{id} — fetch a single collection by ID.
 *
 * Closes F-17-002 (n8n `collection.get` had to LIST + client-filter, which is
 * O(n) and broken under server-side pagination). With this endpoint the n8n
 * node can hit the row directly.
 *
 * Auth follows the same rules as `GET /api/v1/collections`:
 *   - cookie session OR API key with `read` scope
 *   - restricted-mode keys see only collections explicitly granted via the
 *     access map (404 instead of 403 to avoid leaking existence)
 */
import type { RequestHandler } from '@sveltejs/kit';

import { requireUser } from '#lib/server/api-helpers.ts';
import { findCollection } from '#lib/server/services/collections.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { canAccessCollection } from '#lib/server/services/access-control.ts';
import {
	canRead,
	loadAccessMap,
	resolveCollectionAccess,
} from '#lib/server/services/api-key-access.ts';

const restError = (message: string, status = 400) => Response.json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) return restError('API key lacks read scope', 403);

	const { id } = event.params;
	if (!id) return restError('Missing collection id');

	const collection = await findCollection(event.locals.db, id, user.teamId);
	if (!collection) return restError('Collection not found', 404);

	// A restricted collection the caller's user was not given does not exist for
	// them; a key acts as its owner (A3-H-14).
	const reader = {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	};
	if (!(await canAccessCollection(event.locals.db, reader, collection.id))) {
		return restError('Collection not found', 404);
	}

	// Restricted-mode API keys: collapse "no access" into 404 — never confirm
	// existence of a collection the caller cannot read.
	if (apiKey?.restrictedMode) {
		const map = await loadAccessMap(event.locals.db, apiKey);
		if (!canRead(resolveCollectionAccess(map, collection.id))) {
			return restError('Collection not found', 404);
		}
	}

	return Response.json({ data: collection });
};
