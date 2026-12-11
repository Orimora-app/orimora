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

import { requireUser, toServiceActor } from '#lib/server/api-helpers.ts';
import { findCollection } from '#lib/server/services/collections.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { loadReach } from '#lib/server/services/api-key-reach.ts';

const restError = (message: string, status = 400) => Response.json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) return restError('API key lacks read scope', 403);

	const { id } = event.params;
	if (!id) return restError('Missing collection id');

	const collection = await findCollection(event.locals.db, id, user.teamId);
	if (!collection) return restError('Collection not found', 404);

	// Out of reach (not given to the user, or not granted to the key) answers
	// like "not found": never confirm that the collection exists (A3-H-14).
	const reach = await loadReach(event.locals.db, toServiceActor(event), apiKey ?? null);
	if (!(await reach.canReadCollection(collection.id))) {
		return restError('Collection not found', 404);
	}

	return Response.json({ data: collection });
};
