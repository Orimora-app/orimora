import type { RequestHandler } from './$types';
import { getScimAuth, scimJson, scimError } from '#lib/server/scim/http.ts';
import { serviceProviderConfig } from '#lib/server/scim/discovery.ts';

export const GET: RequestHandler = async (event) => {
	if (!getScimAuth(event)) return scimError(401, 'Missing or invalid SCIM bearer token');
	return scimJson(serviceProviderConfig());
};
