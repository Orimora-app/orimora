import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { createGitMirrorConnection } from '$lib/server/services/folder-git-mirror';
import { GitMirrorError } from '$lib/server/services/git-mirror-core';

/**
 * POST /api/folderConnections.gitMirror.create — connect a folder to a Git repo
 * (push). Two-level auth (collection.share + write) in the service; the repo URL is
 * SSRF/allow-list validated and the PAT is encrypted at rest (never returned).
 */
const Schema = z.object({
	collectionId: z.string().uuid(),
	repoUrl: z.string().url(),
	branch: z.string().max(255).optional(),
	pathPrefix: z.string().max(255).optional(),
	commitMessageTemplate: z.string().max(255).optional(),
	token: z.string().min(8).max(500),
});

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const conn = await createGitMirrorConnection(
			event.locals.db,
			toServiceActor(event),
			parsed.data
		);
		return ok(conn, 201);
	} catch (err) {
		if (err instanceof GitMirrorError) return fail(err.message, 400);
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
