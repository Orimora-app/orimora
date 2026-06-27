import type { RequestHandler } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { attachments, documents } from '$lib/server/db/schema';
import {
	canReadAttachment,
	type AttachmentDocumentTarget,
} from '$lib/server/services/access-control';
import { getStorage } from '$lib/server/services/storage';
import { config } from '$lib/server/config';

const ATTACHMENTS_DIR = join(process.cwd(), 'uploads', 'attachments');

const MIME_TYPES: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET: RequestHandler = async ({ params, locals }) => {
	const { teamId, filename } = params;
	if (!teamId || !filename) return new Response('Not Found', { status: 404 });
	if (!UUID_RE.test(teamId)) return new Response('Not Found', { status: 404 });
	if (filename.includes('..') || filename.includes('/')) {
		return new Response('Not Found', { status: 404 });
	}

	if (!locals.user || locals.user.teamId !== teamId) {
		return new Response('Unauthorized', { status: 401 });
	}

	// A3-M-15 + folder-share token (2026-06-27): read is gated by the owning
	// document's access model. Cookie sessions use the team-default model; API-key /
	// folder-share tokens (locals.apiKey) are bounded by scope + publishedOnly +
	// their access map. A dangling attachment (no owning document, e.g. a team logo)
	// stays team-readable for cookie sessions but is denied for tokens. The whole
	// decision lives in canReadAttachmentDocument (fail-closed, unit-tested).
	const urlPath = `/uploads/attachments/${teamId}/${filename}`;
	const [att] = await locals.db
		.select({ documentId: attachments.documentId })
		.from(attachments)
		.where(and(eq(attachments.teamId, teamId), eq(attachments.url, urlPath)))
		.limit(1);

	let doc: AttachmentDocumentTarget | null = null;
	if (att?.documentId) {
		const [row] = await locals.db
			.select({
				id: documents.id,
				collectionId: documents.collectionId,
				createdById: documents.createdById,
				publishedAt: documents.publishedAt,
			})
			.from(documents)
			.where(and(eq(documents.id, att.documentId), eq(documents.teamId, teamId)))
			.limit(1);
		doc = row ?? null;
	}

	const readable = await canReadAttachment(
		locals.db,
		{
			user: {
				userId: locals.user.id,
				teamId,
				isSystemAdmin: locals.user.isSystemAdmin ?? false,
			},
			apiKey: locals.apiKey,
		},
		{ teamId, urlPath, ownerDoc: doc }
	);
	if (!readable) return new Response('Not Found', { status: 404 });

	const ext = extname(filename).toLowerCase();
	const contentType = MIME_TYPES[ext];
	if (!contentType) {
		return new Response('Not Found', { status: 404 });
	}

	// S3 backend: redirect to a short-lived presigned URL so the bytes come
	// straight from the (private) bucket. The redirect itself is never cached —
	// the permission check above must run on every request. Returns null on the
	// local backend, which falls through to streaming the file below.
	const presigned = await getStorage().presignedGetUrl(
		`attachments/${teamId}/${filename}`,
		config.storage.s3.presignTtlSeconds
	);
	if (presigned) {
		return new Response(null, {
			status: 302,
			headers: { Location: presigned, 'Cache-Control': 'private, no-store' },
		});
	}

	try {
		const data = await readFile(join(ATTACHMENTS_DIR, teamId, filename));
		return new Response(data, {
			headers: {
				'Content-Type': contentType,
				'Cache-Control': 'private, max-age=86400',
			},
		});
	} catch {
		return new Response('Not Found', { status: 404 });
	}
};
