import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, ok, fail } from '$lib/server/api-helpers';
import { getDocumentRevisionDiff, findDocument } from '$lib/server/services/documents';
import { canReadDocument } from '$lib/server/services/access-control';

const QuerySchema = z.object({
	documentId: z.string().uuid(),
	fromId: z.string().uuid(),
	toId: z.string().uuid(),
	view: z.enum(['lines', 'inline']).optional(),
});

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const q = event.url.searchParams;
	const parsed = QuerySchema.safeParse({
		documentId: q.get('documentId'),
		fromId: q.get('fromId'),
		toId: q.get('toId'),
		view: q.get('view') ?? undefined,
	});

	if (!parsed.success) {
		return fail('Missing or invalid documentId, fromId, toId, or view', 400);
	}

	const { documentId, fromId, toId, view } = parsed.data;
	const format = view ?? 'lines';

	// A3-H-9: gate restricted-collection reads — the diff exposes full prior
	// revision content, so deny an excluded member before loading revisions.
	const doc = await findDocument(event.locals.db, documentId, user.teamId);
	if (!doc) return fail('Revisions not found', 404);
	const readable = await canReadDocument(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		doc
	);
	if (!readable) return fail('Revisions not found', 404);

	const result = await getDocumentRevisionDiff(
		event.locals.db,
		documentId,
		user.teamId,
		fromId,
		toId,
		format
	);

	if (!result) {
		return fail('Revisions not found', 404);
	}

	const fromPayload = {
		...result.from,
		createdAt: result.from.createdAt.toISOString(),
		authorName: result.from.authorName ?? null,
	};
	const toPayload = {
		...result.to,
		createdAt: result.to.createdAt.toISOString(),
		authorName: result.to.authorName ?? null,
	};

	if ('parts' in result) {
		return ok({
			parts: result.parts,
			from: fromPayload,
			to: toPayload,
			fromMarkdown: result.fromMarkdown,
			toMarkdown: result.toMarkdown,
		});
	}

	return ok({
		lines: result.lines,
		from: fromPayload,
		to: toPayload,
	});
};
