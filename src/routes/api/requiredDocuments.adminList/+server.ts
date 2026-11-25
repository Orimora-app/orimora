import type { RequestHandler } from './$types';
import { requireCapabilityUser, ok, fail, parseQuery } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { z } from 'zod';
import {
	getAdminRequiredDocuments,
	getRequiredDocUserStatus,
	getAdminUserProgress,
} from '#lib/server/services/required-documents.ts';

const QuerySchema = z.object({
	/** Drill-down: per-user status for a single required document. */
	detail: z.string().uuid().optional(),
	/** Switch to the per-person progress view. */
	view: z.enum(['docs', 'users']).optional(),
	search: z.string().max(200).optional(),
	groupId: z.string().uuid().optional(),
	status: z.enum(['all', 'complete', 'incomplete', 'overdue']).optional(),
	page: z.coerce.number().int().min(1).optional(),
	pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.required_reading'))
		return fail('Insufficient permissions', 403);

	const query = parseQuery(event, QuerySchema);

	if (query.detail) {
		const userStatus = await getRequiredDocUserStatus(
			event.locals.db,
			query.detail,
			user.teamId
		);
		return ok(userStatus);
	}

	if (query.view === 'users') {
		const progress = await getAdminUserProgress(event.locals.db, user.teamId, {
			search: query.search,
			groupId: query.groupId,
			status: query.status,
			page: query.page,
			pageSize: query.pageSize,
		});
		return ok(progress);
	}

	const docs = await getAdminRequiredDocuments(event.locals.db, user.teamId);
	return ok(docs);
};
