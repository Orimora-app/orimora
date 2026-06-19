import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { canReadDocument } from '$lib/server/services/access-control';
import { documents, documentTemplates } from '$lib/server/db/schema';
import { firstRowOrThrow } from '$lib/server/db';
import { eq, and, isNull } from 'drizzle-orm';
import { z } from 'zod';

const schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'template.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const [doc] = await event.locals.db
		.select()
		.from(documents)
		// A trashed document must not be resurrected into a template (P0-5).
		.where(
			and(
				eq(documents.id, parsed.data.documentId),
				eq(documents.teamId, user.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);

	if (!doc) return fail('Document not found', 404);

	// A3-H-11: capability alone is the H-3 anti-pattern (IDOR). Gate the source
	// read so a restricted-collection document the actor cannot read is not
	// copied into a team-readable template.
	const readable = await canReadDocument(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		doc
	);
	if (!readable) return fail('Document not found', 404);

	const content =
		doc.content && typeof doc.content === 'object' && !Array.isArray(doc.content)
			? (doc.content as Record<string, unknown>)
			: {};

	const template = firstRowOrThrow(
		await event.locals.db
			.insert(documentTemplates)
			.values({
				name: doc.title ?? 'Untitled Template',
				title: doc.title,
				content,
				text: doc.text ?? '',
				teamId: user.teamId,
				createdById: user.id,
				defaultCollectionId: doc.collectionId,
			})
			.returning(),
		'documents.convertToTemplate'
	);

	return ok(template, 201);
};
