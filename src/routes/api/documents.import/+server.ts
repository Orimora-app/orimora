import { error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, ok, fail, buildGamificationMeta } from '#lib/server/api-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { markdownToTiptapJson } from '#lib/utils/markdown.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';

const MAX_FILE_SIZE = 5 * 1024 * 1024;
// F-03-011 — markdown imports parse + tiptap-convert + DB insert per call.
// Higher cap than collection imports because single-doc imports are common
// (e.g. paste-from-clipboard / drag-drop file).
const IMPORT_RATE_LIMIT_MAX = 30;
const IMPORT_RATE_LIMIT_WINDOW_SEC = 60;

const optionalUuid = z
	.string()
	.uuid()
	.nullish()
	.transform((v) => v ?? null);

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const limit = await checkRateLimit(`import:document:${user.id}`, {
		max: IMPORT_RATE_LIMIT_MAX,
		window: IMPORT_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Import rate limit exceeded. Max ${IMPORT_RATE_LIMIT_MAX} imports per minute.`,
			429
		);
	}

	const contentType = event.request.headers.get('content-type') ?? '';

	let markdown: string;
	let filename: string | null = null;
	let collectionId: string | null = null;
	let parentDocumentId: string | null = null;

	if (contentType.includes('multipart/form-data')) {
		const form = await event.request.formData();
		const file = form.get('file');

		const collectionIdRaw = form.get('collectionId');
		const collectionIdNorm =
			typeof collectionIdRaw === 'string' && collectionIdRaw.length > 0
				? collectionIdRaw
				: undefined;
		const parentDocumentIdRaw = form.get('parentDocumentId');
		const parentDocumentIdNorm =
			typeof parentDocumentIdRaw === 'string' && parentDocumentIdRaw.length > 0
				? parentDocumentIdRaw
				: undefined;

		const collectionParsed = optionalUuid.safeParse(collectionIdNorm);
		if (!collectionParsed.success) return fail('collectionId must be a UUID', 400);
		const parentParsed = optionalUuid.safeParse(parentDocumentIdNorm);
		if (!parentParsed.success) return fail('parentDocumentId must be a UUID', 400);

		collectionId = collectionParsed.data;
		parentDocumentId = parentParsed.data;

		if (!(file instanceof File)) {
			return fail('No file provided');
		}
		if (file.size > MAX_FILE_SIZE) {
			return fail('File exceeds 5 MB limit');
		}
		filename = file.name.replace(/\.md$/i, '');
		markdown = await file.text();
	} else {
		return fail('Content-Type must be multipart/form-data');
	}

	const withoutFrontmatter = markdown.replace(/^---[\s\S]*?---\n?/, '').trim();

	const h1Match = withoutFrontmatter.match(/^#\s+(.+)$/m);
	const title = h1Match?.[1]?.trim() || filename || 'Imported document';
	const bodyWithoutH1 = h1Match
		? withoutFrontmatter.replace(/^#\s+.+\n?/, '').trim()
		: withoutFrontmatter;

	let content: object;
	let text: string;
	try {
		content = markdownToTiptapJson(bodyWithoutH1);
		text = bodyWithoutH1;
	} catch {
		throw error(422, 'Could not parse Markdown');
	}

	const doc = await createDocument(event.locals.db, {
		title,
		content: content as Record<string, unknown>,
		text,
		collectionId: collectionId ?? undefined,
		parentDocumentId: parentDocumentId ?? undefined,
		teamId: user.teamId,
		createdById: user.id,
	});

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.DOCUMENT_IMPORTED,
		doc.id,
		'document'
	);

	return ok(doc, 201, buildGamificationMeta(award));
};
