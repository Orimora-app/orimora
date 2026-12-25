import type { RequestHandler } from './$types';
import { requireCapabilityUser, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { z } from 'zod';
import {
	createRequiredDocument,
	notifyAffectedUsers,
} from '#lib/server/services/required-documents.ts';
import { documents, groups } from '#lib/server/db/schema/index.ts';
import { and, eq, isNull, inArray } from 'drizzle-orm';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const CreateSchema = z
	.object({
		documentId: z.string().uuid(),
		scope: z.enum(['team', 'group']).default('team'),
		// Option A: required reading targets the whole team or one-or-more groups
		// (incl. the system groups Admins/Editors/Members/Viewers). No role axis.
		groupIds: z.array(z.string().uuid()).max(50).optional(),
		dueDate: z.string().datetime().nullable().optional(),
		note: z.string().max(500).nullable().optional(),
	})
	.refine((d) => d.scope !== 'group' || (d.groupIds?.length ?? 0) > 0, {
		message: 'Select at least one group for group-scoped required reading',
		path: ['groupIds'],
	});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.required_reading'))
		return fail('Insufficient permissions', 403);

	const body = await event.request.json();
	const parsed = CreateSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { documentId, scope, groupIds = [], dueDate, note } = parsed.data;

	// Validate the target groups belong to the caller's team (no cross-team /
	// foreign-group scoping). Dedupe first.
	const uniqueGroupIds = [...new Set(groupIds)];
	if (scope === 'group' && uniqueGroupIds.length > 0) {
		const valid = await event.locals.db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.teamId, user.teamId), inArray(groups.id, uniqueGroupIds)));
		if (valid.length !== uniqueGroupIds.length) {
			return fail('One or more groups were not found in your team', 400);
		}
	}

	// F-03-030 — Cross-Team-Pollution defense.
	//
	// Pre-fix: WHERE filtered ONLY on `documents.id`, ignoring teamId. An
	// attacker who knew (or guessed) a UUID from another team could:
	//   1. attach a foreign-team doc as "required reading" in their own team
	//      (the row's `teamId` is the attacker's, the `documentId` is the victim's),
	//   2. cause `notifyAffectedUsers` to write notifications to their own
	//      team-mates that contain the FOREIGN doc's title in the body,
	//      `entityId`, and `/doc/...` URL — Title + UUID + URL all leak.
	//
	// Defense: pin both teamId AND `deletedAt IS NULL` (don't allow trashed
	// docs to be revived as required reading). Same 404-message — do NOT
	// distinguish "wrong team" from "doesn't exist" (no enumeration leak).
	const [doc] = await event.locals.db
		.select({ id: documents.id, title: documents.title })
		.from(documents)
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, user.teamId),
				isNull(documents.deletedAt)
			)
		);
	if (!doc) return fail('Document not found', 404);

	try {
		const reqDoc = await createRequiredDocument(
			event.locals.db,
			{
				documentId,
				teamId: user.teamId,
				createdById: user.id,
				scope,
				dueDate: dueDate ? new Date(dueDate) : null,
				note: note ?? null,
			},
			scope === 'group' ? uniqueGroupIds : []
		);

		await notifyAffectedUsers(event.locals.db, reqDoc, doc.title, user.id);

		// F-06-001: audit trail — compliance-Pflichtdoku is forensic-critical.
		// Required-reading assignments are the legal "we made you read this"
		// evidence; the create event must be preserved alongside the row itself.
		await auditBestEffort(event.locals.db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'required_document.create',
			resourceType: 'required_document',
			resourceId: reqDoc.id,
			metadata: {
				documentId,
				scope,
				groupIds: scope === 'group' ? uniqueGroupIds : [],
				dueDate: dueDate ?? null,
			},
			ipAddress: auditClientAddress(event),
		});

		return ok(reqDoc, 201);
	} catch (err) {
		if (err instanceof Error && err.message.includes('unique')) {
			return fail('This document is already marked as required reading', 409);
		}
		throw err;
	}
};
