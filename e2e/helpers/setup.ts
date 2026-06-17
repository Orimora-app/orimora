/**
 * Shared authenticated page state.
 *
 * Use `test.use({ storageState: AUTH_STATE_FILE })` in test files to skip
 * the login flow. The state is created once in global-setup.ts.
 */
export const AUTH_STATE_FILE = 'e2e/.auth/user.json';
