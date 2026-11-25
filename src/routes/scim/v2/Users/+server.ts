import { FirstAccountRestrictedError } from '#lib/server/auth/account-creation.ts';
import type { RequestHandler } from './$types';
import {
	getScimAuth,
	scimError,
	scimList,
	scimJson,
	parseScimPaging,
	logScimMutation,
} from '#lib/server/scim/http.ts';
import {
	listUsers,
	serializeUser,
	provisionUser,
	userVersion,
	ScimFilterError,
	type ScimUserInput,
} from '#lib/server/scim/users.ts';
import { scimBaseUrl } from '#lib/server/scim/discovery.ts';
import { logger } from '#lib/server/logger.ts';

export const GET: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');

	const { startIndex, count } = parseScimPaging(event.url);
	const filter = event.url.searchParams.get('filter');
	try {
		const { rows, total } = await listUsers(event.locals.db, auth.teamId, {
			filter,
			offset: startIndex - 1,
			limit: count,
		});
		return scimList(rows.map(serializeUser), total, startIndex, rows.length);
	} catch (err) {
		if (err instanceof ScimFilterError) return scimError(400, err.message, 'invalidFilter');
		throw err;
	}
};

export const POST: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');

	let input: ScimUserInput;
	try {
		input = (await event.request.json()) as ScimUserInput;
	} catch {
		return scimError(400, 'Invalid JSON body', 'invalidSyntax');
	}

	try {
		const { row, created } = await provisionUser(event.locals.db, auth.teamId, input);
		logger.info('SCIM user provisioned', { teamId: auth.teamId, userId: row.id, created });
		await logScimMutation(event, auth, {
			action: created ? 'scim.user.provision' : 'scim.user.update',
			resourceType: 'user',
			resourceId: row.id,
			metadata: { created },
		});
		return scimJson(serializeUser(row), created ? 201 : 200, {
			Location: `${scimBaseUrl()}/Users/${row.id}`,
			ETag: userVersion(row),
		});
	} catch (err) {
		if (err instanceof ScimFilterError) return scimError(400, err.message, 'invalidValue');
		// An instance without any account: the operator creates the first one.
		if (err instanceof FirstAccountRestrictedError) return scimError(403, err.message);
		throw err;
	}
};
