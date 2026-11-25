import type { RequestHandler } from './$types';
import {
	getScimAuth,
	scimError,
	scimErrorResponse,
	scimList,
	scimJson,
	parseScimPaging,
	logScimMutation,
} from '#lib/server/scim/http.ts';
import {
	listGroupsScim,
	serializeGroup,
	createGroupScim,
	groupVersion,
	type ScimGroupInput,
} from '#lib/server/scim/groups.ts';
import { scimBaseUrl } from '#lib/server/scim/discovery.ts';
import { logger } from '#lib/server/logger.ts';

export const GET: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const { startIndex, count } = parseScimPaging(event.url);
	const filter = event.url.searchParams.get('filter');
	try {
		const { rows, total } = await listGroupsScim(event.locals.db, auth.teamId, {
			filter,
			offset: startIndex - 1,
			limit: count,
		});
		const resources = await Promise.all(rows.map((r) => serializeGroup(event.locals.db, r)));
		return scimList(resources, total, startIndex, rows.length);
	} catch (err) {
		return scimErrorResponse(err);
	}
};

export const POST: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	let input: ScimGroupInput;
	try {
		input = (await event.request.json()) as ScimGroupInput;
	} catch {
		return scimError(400, 'Invalid JSON body', 'invalidSyntax');
	}
	try {
		const { row, created } = await createGroupScim(event.locals.db, auth.teamId, input);
		logger.info('SCIM group provisioned', { teamId: auth.teamId, groupId: row.id, created });
		await logScimMutation(event, auth, {
			action: created ? 'scim.group.create' : 'scim.group.update',
			resourceType: 'group',
			resourceId: row.id,
			metadata: { created },
		});
		const body = await serializeGroup(event.locals.db, row);
		return scimJson(body, created ? 201 : 200, {
			Location: `${scimBaseUrl()}/Groups/${row.id}`,
			ETag: groupVersion(row),
		});
	} catch (err) {
		return scimErrorResponse(err);
	}
};
