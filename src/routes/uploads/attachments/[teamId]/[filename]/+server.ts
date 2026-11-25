import type { RequestHandler } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { attachments, documents } from '#lib/server/db/schema/index.ts';
import {
	canReadAttachment,
	type AttachmentDocumentTarget,
} from '#lib/server/services/access-control.ts';
import { getStorage } from '#lib/server/services/storage/index.ts';
import { config } from '#lib/server/config.ts';

const ATTACHMENTS_DIR = join(process.cwd(), 'uploads', 'attachments');

const MIME_TYPES: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.svg': 'image/svg+xml',
};

/**
 * Defense-in-depth for SVG responses: the bytes were sanitised at upload
 * (`sanitizeSvg`), but if a direct navigation ever renders the file as a
 * document, this CSP blocks script/external loads anyway. `<img>` embeds are
 * unaffected. (On the S3 backend the presigned redirect serves from the bucket
 * origin instead — a script there could not touch the app origin.)
 */
const SVG_RESPONSE_HEADERS = {
	'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
	'X-Content-Type-Options': 'nosniff',
} as const;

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

	// A3-M-15 + folder-share token (2026-06-27): read is gated in canReadAttachment.
	// API-key / folder-share tokens (locals.apiKey) are content-based (the URL must
	// be referenced by a published, in-scope document). Cookie sessions keep the
	// linked-document model, which needs the attachment's owning document resolved;
	// tokens don't, so we skip that lookup for them.
	const urlPath = `/uploads/attachments/${teamId}/${filename}`;

	let ownerDoc: AttachmentDocumentTarget | null = null;
	if (!locals.apiKey) {
		const [att] = await locals.db
			.select({ documentId: attachments.documentId })
			.from(attachments)
			.where(and(eq(attachments.teamId, teamId), eq(attachments.url, urlPath)))
			.limit(1);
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
			ownerDoc = row ?? null;
		}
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
		{ teamId, urlPath, ownerDoc }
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
				...(contentType === 'image/svg+xml' ? SVG_RESPONSE_HEADERS : {}),
			},
		});
	} catch {
		return new Response('Not Found', { status: 404 });
	}
};
