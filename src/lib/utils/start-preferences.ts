/**
 * Reads whether the app should open the user's last viewed document instead of
 * the home page when it starts. Off unless the user turned it on.
 */
export function getResumeLastDocument(preferences: unknown): boolean {
	if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
		return false;
	}
	return (preferences as Record<string, unknown>).resumeLastDocument === true;
}

/**
 * Entry path of the app. The root route resolves it to the last viewed
 * document or the home page, so sign-in flows send users here instead of
 * deciding themselves.
 */
export const APP_START_PATH = '/';
