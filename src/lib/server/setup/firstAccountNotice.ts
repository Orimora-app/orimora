/**
 * Startup log line for an instance without any account.
 *
 * The first account is bound to the operator (auth/account-creation.ts). An
 * operator who only filled in the mail settings would otherwise wait for a
 * sign-in mail that is never sent, so the log says what to do. The address in
 * INITIAL_ADMIN_EMAIL is personal data and stays out of the log.
 */
import type { DbOrTx } from '#lib/server/db/index.ts';
import { getFirstAccountMode, type FirstAccountMode } from '#lib/server/auth/account-creation.ts';
import { logger } from '#lib/server/logger.ts';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function reportFirstAccountAtStartup(db: DbOrTx): Promise<FirstAccountMode> {
	const mode = await getFirstAccountMode(db);
	if (mode === null) return mode;

	if (mode === 'operator_only') {
		logger.warn(
			'No account exists yet and INITIAL_ADMIN_EMAIL is not set: sign-in by email is locked ' +
				'until the first account exists. Create it from the server with ' +
				'"node scripts/login-link.mjs <email>" inside the app container ' +
				'(docker exec -it <container> node scripts/login-link.mjs <email>), ' +
				'or set INITIAL_ADMIN_EMAIL to the address that may sign in first and restart.'
		);
	} else if (!EMAIL_SHAPE.test(mode.email)) {
		logger.error(
			'No account exists yet and INITIAL_ADMIN_EMAIL is not an email address: nobody can ' +
				'create the first account. Correct the variable and restart.'
		);
	} else {
		logger.info(
			'No account exists yet: only the address in INITIAL_ADMIN_EMAIL can create the first ' +
				'account, by a mailed sign-in link or with "node scripts/login-link.mjs <that address>".'
		);
	}
	return mode;
}
