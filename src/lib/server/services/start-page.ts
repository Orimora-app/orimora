import type { DbOrTx } from '#lib/server/db/index.ts';
import { getResumeLastDocument } from '#lib/utils/start-preferences.ts';
import { getRecentDocuments } from './views.ts';

/** Where the app lands when nothing more specific was requested. */
export const HOME_PATH = '/home';

export interface StartPageUser {
	id: string;
	teamId: string | null;
	isSystemAdmin?: boolean | null;
	preferences: unknown;
}

/**
 * Path the app opens on for this user: the last viewed document when they
 * turned that on, otherwise the home page. The lookup is access-filtered and
 * skips trashed and archived documents, so a document the user may no longer
 * read falls through to the next one, and to the home page when none is left.
 */
export async function resolveStartPath(db: DbOrTx, user: StartPageUser): Promise<string> {
	if (!user.teamId || !getResumeLastDocument(user.preferences)) return HOME_PATH;
	const [last] = await getRecentDocuments(db, user.id, user.teamId, 1, {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});
	return last ? `/doc/${last.id}` : HOME_PATH;
}
