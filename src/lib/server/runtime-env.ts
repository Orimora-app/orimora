import * as declared from '$app/env/private';

/**
 * The private environment as one object, read when the app starts.
 *
 * Every variable is declared in `src/env.ts`; SvelteKit exposes each as a named
 * export of `$app/env/private`. `config.ts` is the only consumer and reads them
 * as `env.NAME`, so this module gathers the exports once. A variable that is
 * not declared in `src/env.ts` is a compile error here, not a silent
 * `undefined` at runtime.
 *
 * Outside SvelteKit (unit tests, the standalone MCP server) this module is
 * replaced by a stand-in that reads `process.env`.
 */
export const env = declared;
