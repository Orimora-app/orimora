import type { RequestHandler } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { getStorage } from '#lib/server/services/storage/index.ts';
import { config } from '#lib/server/config.ts';

const AVATARS_DIR = join(process.cwd(), 'uploads', 'avatars');

const MIME_TYPES: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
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

	// S3 backend: redirect to a short-lived presigned URL. `no-store` so the
	// cached redirect never outlives the presigned URL. Returns null locally.
	const presigned = await getStorage().presignedGetUrl(
		`avatars/${filename}`,
		config.storage.s3.presignTtlSeconds
	);
	if (presigned) {
		return new Response(null, {
			status: 302,
			headers: { Location: presigned, 'Cache-Control': 'private, no-store' },
		});
	}

	try {
		const data = await readFile(join(AVATARS_DIR, filename));
		return new Response(data, {
			headers: {
				'Content-Type': contentType,
				'Cache-Control': 'public, max-age=31536000, immutable',
			},
		});
	} catch {
		return new Response('Not Found', { status: 404 });
	}
};
