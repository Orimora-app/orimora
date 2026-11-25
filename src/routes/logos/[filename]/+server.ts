import type { RequestHandler } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { getStorage } from '#lib/server/services/storage/index.ts';
import { config } from '#lib/server/config.ts';

const LOGOS_DIR = join(process.cwd(), 'uploads', 'logos');

const MIME_TYPES: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.svg': 'image/svg+xml',
};

export const GET: RequestHandler = async ({ params }) => {
	const filename = params.filename;
	if (!filename || filename.includes('..') || filename.includes('/')) {
		return new Response('Not Found', { status: 404 });
	}

	const ext = extname(filename).toLowerCase();
	const contentType = MIME_TYPES[ext];
	if (!contentType) {
		return new Response('Not Found', { status: 404 });
	}

	// S3 backend: redirect to a short-lived presigned URL. SVGs are forced to
	// download (`attachment`) — S3 can't carry the per-response CSP/sandbox the
	// local path uses (L-9), and a downloaded SVG can't execute as a document.
	const presigned = await getStorage().presignedGetUrl(
		`logos/${filename}`,
		config.storage.s3.presignTtlSeconds,
		{ contentType, disposition: ext === '.svg' ? 'attachment' : 'inline' }
	);
	if (presigned) {
		return new Response(null, {
			status: 302,
			headers: { Location: presigned, 'Cache-Control': 'private, no-store' },
		});
	}

	try {
		const data = await readFile(join(LOGOS_DIR, filename));
		return new Response(data, {
			headers: {
				'Content-Type': contentType,
				'Cache-Control': 'public, max-age=31536000, immutable',
				// L-9: defense-in-depth for the SVG case. Uploaded SVGs are already
				// DOMPurify-sanitised, but if one is loaded as a TOP-LEVEL document
				// (direct navigation to /logos/x.svg) the page-level CSP does not
				// apply to this raw Response. A locked-down per-response CSP + sandbox
				// neutralises any script/embedded-content vector; `nosniff` stops the
				// browser re-interpreting the fixed Content-Type.
				'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
				'X-Content-Type-Options': 'nosniff',
			},
		});
	} catch {
		return new Response('Not Found', { status: 404 });
	}
};
