import type { RequestHandler } from './$types';
import { getScimAuth, scimList, scimError } from '#lib/server/scim/http.ts';
import { schemas } from '#lib/server/scim/discovery.ts';

export const GET: RequestHandler = async (event) => {
	if (!getScimAuth(event)) return scimError(401, 'Missing or invalid SCIM bearer token');
	const defs = schemas();
	return scimList(defs, defs.length, 1, defs.length);
};
