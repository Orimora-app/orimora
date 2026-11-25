import type { RequestHandler } from './$types';
import { getScimAuth, scimList, scimError } from '#lib/server/scim/http.ts';
import { resourceTypes } from '#lib/server/scim/discovery.ts';

export const GET: RequestHandler = async (event) => {
	if (!getScimAuth(event)) return scimError(401, 'Missing or invalid SCIM bearer token');
	const types = resourceTypes();
	return scimList(types, types.length, 1, types.length);
};
