import type { RequestHandler } from './$types';
import {
	getScimAuth,
	scimError,
	scimErrorResponse,
	scimJson,
	ifMatchMismatch,
	logScimMutation,
} from '#lib/server/scim/http.ts';
import {
	getGroupRow,
	serializeGroup,
	groupVersion,
	patchGroupScim,
	renameGroupScim,
	deleteGroupScim,
	type ScimGroupInput,
} from '#lib/server/scim/groups.ts';
import { logger } from '#lib/server/logger.ts';

export const GET: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const row = await getGroupRow(event.locals.db, auth.teamId, event.params.id!);
	if (!row) return scimError(404, 'Group not found');
	return scimJson(await serializeGroup(event.locals.db, row), 200, { ETag: groupVersion(row) });
};

export const PUT: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const current = await getGroupRow(event.locals.db, auth.teamId, event.params.id!);
	if (!current) return scimError(404, 'Group not found');
	if (ifMatchMismatch(event, groupVersion(current))) {
		return scimError(412, 'Precondition failed: resource has changed');
	}
	let input: ScimGroupInput;
	try {
		input = (await event.request.json()) as ScimGroupInput;
	} catch {
		return scimError(400, 'Invalid JSON body', 'invalidSyntax');
	}
	try {
		// Replace = rename + set members to exactly the supplied list.
		if (input.displayName?.trim()) {
			await renameGroupScim(
				event.locals.db,
				auth.teamId,
				event.params.id!,
				input.displayName.trim()
			);
		}
		const row = await patchGroupScim(event.locals.db, auth.teamId, event.params.id!, [
			{ op: 'replace', path: 'members', value: input.members ?? [] },
		]);
		logger.info('SCIM group replaced', { teamId: auth.teamId, groupId: row.id });
		await logScimMutation(event, auth, {
			action: 'scim.group.update',
			resourceType: 'group',
			resourceId: row.id,
			metadata: { via: 'PUT' },
		});
		return scimJson(await serializeGroup(event.locals.db, row), 200, {
			ETag: groupVersion(row),
		});
	} catch (err) {
		return scimErrorResponse(err);
	}
};

export const PATCH: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const current = await getGroupRow(event.locals.db, auth.teamId, event.params.id!);
	if (!current) return scimError(404, 'Group not found');
	if (ifMatchMismatch(event, groupVersion(current))) {
		return scimError(412, 'Precondition failed: resource has changed');
	}
	let body: { Operations?: Array<{ op?: string; path?: string; value?: unknown }> };
	try {
		body = (await event.request.json()) as typeof body;
	} catch {
		return scimError(400, 'Invalid JSON body', 'invalidSyntax');
	}
	try {
		const row = await patchGroupScim(
			event.locals.db,
			auth.teamId,
			event.params.id!,
			body.Operations ?? []
		);
		logger.info('SCIM group patched', { teamId: auth.teamId, groupId: row.id });
		await logScimMutation(event, auth, {
			action: 'scim.group.update',
			resourceType: 'group',
			resourceId: row.id,
			metadata: { via: 'PATCH', ops: (body.Operations ?? []).length },
		});
		return scimJson(await serializeGroup(event.locals.db, row), 200, {
			ETag: groupVersion(row),
		});
	} catch (err) {
		return scimErrorResponse(err);
	}
};

export const DELETE: RequestHandler = async (event) => {
	const auth = getScimAuth(event);
	if (!auth) return scimError(401, 'Missing or invalid SCIM bearer token');
	const current = await getGroupRow(event.locals.db, auth.teamId, event.params.id!);
	if (!current) return scimError(404, 'Group not found');
	if (ifMatchMismatch(event, groupVersion(current))) {
		return scimError(412, 'Precondition failed: resource has changed');
	}
	try {
		await deleteGroupScim(event.locals.db, auth.teamId, event.params.id!);
		logger.info('SCIM group deleted', { teamId: auth.teamId, groupId: event.params.id });
		await logScimMutation(event, auth, {
			action: 'scim.group.delete',
			resourceType: 'group',
			resourceId: event.params.id!,
		});
		return scimJson(null, 204);
	} catch (err) {
		return scimErrorResponse(err);
	}
};
