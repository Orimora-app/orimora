/* oxlint-disable no-console -- dev-server plugin: there is no app logger at config time */
import { csp } from './src/csp.config.ts';
import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { sveltekit } from '@sveltejs/kit/vite';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import { LOCALE_COOKIE_NAME } from './src/lib/i18n-config';

/**
 * Vite plugin that intercepts WebSocket upgrades on /collab and
 * forwards them to the Hocuspocus collaboration server.
 *
 * The module is pre-loaded on the first incoming HTTP request (which always
 * happens before any WebSocket upgrade). This ensures the upgrade handler
 * can call handleCollabUpgrade synchronously — no async gap that could
 * cause the socket to be closed before the upgrade completes.
 */
function collabWebSocket(): Plugin {
	/*
	 * HMR-CORRECTNESS NOTE:
	 *
	 * The previous implementation cached the resolved `handleCollabUpgrade`
	 * function in a closure variable AFTER the first ssrLoadModule. When
	 * Vite hot-reloaded src/lib/server/collaboration/hocuspocus.ts, the
	 * module graph WAS updated, but our cached function reference still
	 * pointed at the original closure — so any edit to that file was
	 * silently ignored at runtime until the dev server was restarted.
	 *
	 * Fix: always re-resolve the export from the current module on every
	 * upgrade. `ssrLoadModule` is itself cached by Vite (and invalidated
	 * by HMR), so this is cheap on the warm path.
	 */
	const MODULE_PATH = '/src/lib/server/collaboration/hocuspocus.ts';

	async function loadHandler(
		server: ViteDevServer
	): Promise<((req: unknown, sock: unknown, head: unknown) => void) | null> {
		try {
			const mod = await server.ssrLoadModule(MODULE_PATH);
			return mod.handleCollabUpgrade as (req: unknown, sock: unknown, head: unknown) => void;
		} catch (err) {
			console.error('[collab] Failed to load collaboration module:', err);
			return null;
		}
	}

	return {
		name: 'orimora-collab-ws',
		configureServer(server: ViteDevServer) {
			// Pre-warm the module so its singletons (WSS, Hocuspocus
			// server) are initialised before the first WS upgrade arrives.
			server.middlewares.use((_req, _res, next) => {
				void loadHandler(server);
				next();
			});

			server.httpServer?.on('upgrade', (request, socket, head) => {
				if (!request.url?.startsWith('/collab')) return;

				loadHandler(server)
					.then((handler) => {
						if (handler) {
							handler(request, socket, head);
						} else {
							console.error(
								'[collab] handleCollabUpgrade unavailable, destroying socket'
							);
							socket.destroy();
						}
					})
					.catch((err) => {
						console.error('[collab] upgrade handler error:', err);
						socket.destroy();
					});
			});
		},
	};
}

export default defineConfig({
	/*
	 * Workaround for vitejs/vite#22419 (Vite 8.0.11-8.0.13):
	 * `__BUNDLED_DEV__` and `__SERVER_FORWARD_CONSOLE__` are NOT replaced
	 * by the clientInjectionsPlugin in the served `/@vite/client.mjs`,
	 * causing `ReferenceError: __BUNDLED_DEV__ is not defined` at runtime.
	 *
	 * The crash kills the HMR client before hydration finishes — the
	 * symptom is that route content (e.g. the document editor) flickers
	 * up and then disappears as the broken client tears the app down.
	 *
	 * Defining the literals here makes esbuild/Rolldown substitute them
	 * during the served-asset pipeline, restoring a clean boot.
	 *
	 * Remove once the issue is fixed upstream and we've pinned that
	 * version (track https://github.com/vitejs/vite/issues/22419).
	 */
	define: {
		__BUNDLED_DEV__: 'false',
		__SERVER_FORWARD_CONSOLE__: 'false',
	},
	plugins: [
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			// Physical files, as the CLI writes them too (`yarn paraglide:compile` in CI
			// and Docker). Vitest and svelte-check read them without this plugin.
			outputStructure: 'message-modules',
			strategy: ['cookie', 'baseLocale'],
			cookieName: LOCALE_COOKIE_NAME,
			routeStrategies: [
				{ match: '/api/:path(.*)?', exclude: true },
				{ match: '/collab/:path(.*)?', exclude: true },
			],
		}),

		sveltekit({
			preprocess: vitePreprocess(),
			adapter: adapter({ out: 'build' }),
			csp,
		}),
		collabWebSocket(),
	],
	ssr: {
		/*
		 * @atlaskit/pragmatic-drag-and-drop uses package.json `exports` subpath
		 * mappings (e.g. "./element/adapter"). Node.js ESM resolves these
		 * correctly for regular node_modules, but SvelteKit's adapter-node SSR
		 * bundle treats them as externals which causes ERR_UNSUPPORTED_DIR_IMPORT
		 * at runtime. Bundling them with Vite for SSR makes Vite's own resolver
		 * handle the subpath exports — fixing the server 500s.
		 */
		noExternal: [
			'@atlaskit/pragmatic-drag-and-drop',
			'@atlaskit/pragmatic-drag-and-drop-hitbox',
			'@atlaskit/pragmatic-drag-and-drop-auto-scroll',
		],
	},
});
