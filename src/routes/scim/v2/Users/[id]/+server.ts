import type { RequestHandler } from './$types';
import {
	getScimAuth,
	scimError,
	scimJson,
	ifMatchMismatch,
	logScimMutation,
} from '#lib/server/scim/http.ts';
import {
	getUser,
	serializeUser,
	userVersion,
	updateUserAttributes,
	deactivateUser,
	mapPatchToChanges,
	mapName,
	type ScimUserInput,
	type ScimPatchOp,
} from '#lib/server/scim/users.ts';
import { logger } from '#lib/server/logger.ts';

export const GET: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const row = await getUser(event.locals.db, auth.teamId, event.params.id!);
	if (!row) return scimError(404, 'User not found');
	return scimJson(serializeUser(row), 200, { ETag: userVersion(row) });
};

export const PUT: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');

	const current = await getUser(event.locals.db, auth.teamId, event.params.id!);
	if (!current) return scimError(404, 'User not found');
	if (ifMatchMismatch(event, userVersion(current))) {
		return scimError(412, 'Precondition failed: resource has changed');
	}

	let input: ScimUserInput;
	try {
		input = (await event.request.json()) as ScimUserInput;
	} catch {
		return scimError(400, 'Invalid JSON body', 'invalidSyntax');
	}

	// Full replace of the mutable mapped attributes.
	const row = await updateUserAttributes(event.locals.db, auth.teamId, event.params.id!, {
		name: mapName(input),
		externalId: input.externalId?.trim() || null,
		active: input.active ?? true,
	});
	if (!row) return scimError(404, 'User not found');
	logger.info('SCIM user replaced', { teamId: auth.teamId, userId: row.id });
	await logScimMutation(event, auth, {
		action: 'scim.user.update',
		resourceType: 'user',
		resourceId: row.id,
		metadata: { active: input.active ?? true, via: 'PUT' },
	});
	return scimJson(serializeUser(row), 200, { ETag: userVersion(row) });
};

export const PATCH: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');

	const current = await getUser(event.locals.db, auth.teamId, event.params.id!);
	if (!current) return scimError(404, 'User not found');
	if (ifMatchMismatch(event, userVersion(current))) {
		return scimError(412, 'Precondition failed: resource has changed');
	}

	let body: { Operations?: ScimPatchOp[] };
	try {
		body = (await event.request.json()) as { Operations?: ScimPatchOp[] };
	} catch {
		return scimError(400, 'Invalid JSON body', 'invalidSyntax');
	}
	const changes = mapPatchToChanges(body.Operations ?? []);
	const row = await updateUserAttributes(event.locals.db, auth.teamId, event.params.id!, changes);
	if (!row) return scimError(404, 'User not found');
	logger.info('SCIM user patched', { teamId: auth.teamId, userId: row.id, changes });
	// A deactivation/reactivation via PATCH is a security-relevant access change —
	// record it as such; an attribute-only patch is a plain update.
	const action =
		changes.active === false
			? 'scim.user.deactivate'
			: changes.active === true
				? 'scim.user.reactivate'
				: 'scim.user.update';
	await logScimMutation(event, auth, {
		action,
		resourceType: 'user',
		resourceId: row.id,
		metadata: { active: changes.active ?? null, via: 'PATCH' },
	});
	return scimJson(serializeUser(row), 200, { ETag: userVersion(row) });
};

export const DELETE: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const current = await getUser(event.locals.db, auth.teamId, event.params.id!);
	if (!current) return scimError(404, 'User not found');
	if (ifMatchMismatch(event, userVersion(current))) {
		return scimError(412, 'Precondition failed: resource has changed');
	}
	// Non-destructive: SCIM DELETE deactivates (suspends), never hard-deletes.
	await deactivateUser(event.locals.db, auth.teamId, event.params.id!);
	logger.info('SCIM user deactivated via DELETE', { teamId: auth.teamId, userId: current.id });
	await logScimMutation(event, auth, {
		action: 'scim.user.deactivate',
		resourceType: 'user',
		resourceId: current.id,
		metadata: { via: 'DELETE' },
	});
	return scimJson(null, 204);
};
