import type { RequestHandler } from './$types';
import { requireCapabilityUser, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { z } from 'zod';
import { deleteRequiredDocument } from '#lib/server/services/required-documents.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const DeleteSchema = z.object({
	id: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.required_reading'))
		return fail('Insufficient permissions', 403);

	const body = await event.request.json();
	const parsed = DeleteSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const deleted = await deleteRequiredDocument(event.locals.db, parsed.data.id, user.teamId);
	if (!deleted) return fail('Required document not found', 404);

	// F-06-001: audit trail for required-doc removal. Compliance-relevant:
	// removing a required-reading assignment is the legal equivalent of
	// "this requirement no longer applies" — must be timestamped + attributed.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'required_document.delete',
		resourceType: 'required_document',
		resourceId: parsed.data.id,
		ipAddress: auditClientAddress(event),
	});

	return ok({ deleted: true });
};
