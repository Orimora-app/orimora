import { Server } from '@hocuspocus/server';
import { Database } from '@hocuspocus/extension-database';
import { Throttle } from '@hocuspocus/extension-throttle';
import { eq } from 'drizzle-orm';
import type { onAuthenticatePayload, fetchPayload, storePayload } from '@hocuspocus/server';
import type { Doc as YDoc } from 'yjs';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { config } from '../config';
import { logger } from '../logger';
import { getErrorTracker } from '../observability/error-tracker';
import { getDb, type DbOrTx } from '../db';
import { yjsDocuments, documents, users, sessions, teams } from '../db/schema';
import { getEditorSchema } from '$lib/editor-schema';
import {
	assertResourceAccess,
	AccessDeniedError,
	type ServiceActor,
} from '../services/access-control';
import { loadUserCapabilities } from '../services/capabilities';
import { isMfaGateBlocking } from '../services/mfa-enforcement';
import { registerCollabConnection, unregisterCollabConnection } from './connection-registry';
import { isAllowedOrigin } from '../utils/origin';
import { deriveContentFromYDoc, persistYState } from './body-projection';
import { persistContent } from '../services/documents';
import { captureEditorUpdate } from './history-capture';

const SESSION_COOKIE_NAME = 'session';

/**
 * Adapts a Node `IncomingMessage` (from `ws.handleUpgrade`) to a Web
 * Standard `Request`, which Hocuspocus v4 expects in `handleConnection`.
 *
 * Hocuspocus internally reads `request.headers` (treated as a `Headers`
 * instance) and `request.url`. Passing the raw `IncomingMessage` would
 * leak a plain header object whose `.get(...)` access throws at runtime.
 */
function toWebRequest(req: IncomingMessage): Request {
	const headers = new Headers();
	for (const [key, value] of Object.entries(req.headers)) {
		if (Array.isArray(value)) {
			for (const v of value) headers.append(key, v);
		} else if (value !== undefined) {
			headers.set(key, value);
		}
	}
	const host = req.headers.host ?? 'localhost';
	return new Request(`http://${host}${req.url ?? '/'}`, {
		method: req.method ?? 'GET',
		headers,
	});
}

/**
 * Tagged error for *expected* `onAuthenticate` rejections — missing
 * cookie, expired session, no team binding, or per-doc ACL deny.
 *
 * Browsers re-attempt collab WebSocket connections aggressively (every
 * few seconds while a tab is alive but unauthenticated), so each such
 * rejection is a routine event, not an operational error. The
 * structured `logger.warn(...)` call right before the throw is the
 * single source of truth for "what got rejected and why" — the outer
 * `catch` then short-circuits without re-logging the same fact at
 * `error` level (which would also dump a useless stack trace).
 *
 * Anything OTHER than this class hitting the catch is an unexpected
 * fault (DB outage, code bug, third-party throw) and DOES warrant the
 * full error log + stack.
 */
export class CollabAuthRejection extends Error {
	constructor(reason: string) {
		super(reason);
		this.name = 'CollabAuthRejection';
	}
}

/**
 * Extracts the session cookie value from a raw Cookie header string.
 */
function parseSessionCookie(cookieHeader: string | string[] | undefined): string | null {
	const raw = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
	if (!raw) return null;
	const match = raw
		.split(';')
		.map((c) => c.trim())
		.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
	return match ? match.slice(SESSION_COOKIE_NAME.length + 1) : null;
}

/**
 * Curated palette for collab cursors. Constraints:
 *   - 6-digit hex values (y-prosemirror rejects anything else and
 *     logs "A user uses an unsupported color format").
 *   - Contrast ≥ 4.5 :1 against #ffffff (WCAG AA for caret + chip text).
 *   - Clearly distinguishable from one another so multi-user sessions
 *     stay readable at a glance.
 *   - Eight colors: covers typical team sizes; with more users
 *     repeats are unavoidable, but evenly spread.
 *
 * On the client side the hex color is set as a CSS custom property,
 * and the chip's "light background" portion is produced via
 * `color-mix(in srgb, var(--user-color) 15%, transparent)`. This keeps
 * the "dark foreground on light background" scheme consistent across
 * the whole palette without shipping two values per user.
 */
const COLLAB_USER_PALETTE = [
	'#15803d', // green
	'#1d4ed8', // blue
	'#be185d', // pink
	'#a16207', // amber
	'#6d28d9', // violet
	'#0f766e', // teal
	'#c2410c', // orange
	'#4338ca', // indigo
] as const;

/**
 * Deterministic hex color derived from a user ID. Stable across sessions,
 * i.e. the same user always gets the same color in every document.
 */
export function userIdToColor(userId: string): string {
	let hash = 0;
	for (let i = 0; i < userId.length; i++) {
		hash = userId.charCodeAt(i) + ((hash << 5) - hash);
	}
	const idx = Math.abs(hash) % COLLAB_USER_PALETTE.length;
	// Modulo into a known-non-empty palette literal — narrow with `!`.
	return COLLAB_USER_PALETTE[idx]!;
}

/**
 * Loads the initial Yjs state served to a joining collaboration client: the
 * cached `yjsDocuments` row if present, otherwise built once from the canonical
 * ProseMirror JSON in `documents.content` and then cached.
 *
 * Extracted from the `Database.fetch` closure so the read model is testable in
 * isolation (P0-3). The soft-delete guard lives here, up front, on purpose:
 * soft-deleting a document does NOT clear its cached `yjsDocuments` row, so a
 * filter on the rebuild fallback alone would still serve a trashed document
 * that was opened before. Checking `deletedAt` first covers BOTH paths.
 */
export async function loadCollabInitialState(
	db: DbOrTx,
	documentId: string
): Promise<Buffer | null> {
	// A trashed document must never be loaded into the editor (P0-3). Done before
	// the cache lookup because soft-delete leaves the cached Yjs state in place.
	const [meta] = await db
		.select({ deletedAt: documents.deletedAt })
		.from(documents)
		.where(eq(documents.id, documentId))
		.limit(1);
	if (!meta || meta.deletedAt !== null) return null;

	const [row] = await db
		.select({ state: yjsDocuments.state })
		.from(yjsDocuments)
		.where(eq(yjsDocuments.documentId, documentId))
		.limit(1);

	if (row?.state) {
		return row.state;
	}

	const [doc] = await db
		.select({ content: documents.content })
		.from(documents)
		.where(eq(documents.id, documentId))
		.limit(1);

	if (!doc?.content) return null;

	try {
		const { prosemirrorJSONToYDoc } = await import('y-prosemirror');
		const Y = await import('yjs');
		const schema = getEditorSchema();
		const ydoc = prosemirrorJSONToYDoc(schema, doc.content, 'prosemirror');
		const state = Buffer.from(Y.encodeStateAsUpdate(ydoc));
		ydoc.destroy();

		await db
			.insert(yjsDocuments)
			.values({
				documentId,
				state,
				updatedAt: new Date(),
			})
			.onConflictDoUpdate({
				target: yjsDocuments.documentId,
				set: { state, updatedAt: new Date() },
			});

		logger.info('Created initial Yjs state from document content', {
			documentId,
			stateSize: state.length,
		});

		return state;
	} catch (err) {
		// H-1: returning null makes Hocuspocus treat the doc as empty — a later store
		// could then overwrite real content. Escalate at `fatal` (data-loss risk) so
		// a DB fault during lazy migration is never silently swallowed.
		logger.error('Failed to convert document content to Yjs state', {
			documentId,
			error: err instanceof Error ? err.message : String(err),
		});
		getErrorTracker().captureException(err, {
			level: 'fatal',
			transaction: 'collab.loadInitialState',
			tags: { subsystem: 'db' },
		});
		return null;
	}
}

/**
 * C2: keeps the canonical ProseMirror JSON in `documents.content` current from the
 * live Yjs state. Hocuspocus persists only the binary Yjs state in `yjs_documents`,
 * and `loadCollabInitialState` prefers that binary state over `documents.content`
 * (see above) — so without this mirror, `documents.content` silently lags behind
 * every collaborative edit. Anything that treats `documents.content` as the source
 * of truth (markdown/zip export, git-mirror, search index, and the dereferenced-
 * attachment GC) would then act on stale content and could, for instance, delete an
 * image that is still live in the session.
 *
 * We write `content` + `text` ONLY — deliberately without bumping the `revision`
 * counter, snapshotting a revision, or rebuilding the backlink index. Those remain
 * owned by the debounced client save through `saveDocumentContent`; the mirror is a
 * pure freshness safety-net, so it must not create revision/backlink churn every
 * store debounce.
 */
export async function mirrorYStateToDocumentContent(
	db: DbOrTx,
	documentId: string,
	ydoc: YDoc
): Promise<void> {
	const derived = await deriveContentFromYDoc(ydoc);
	await persistContent(db, documentId, derived.content, derived.text);
}

// HMR-safe singletons via globalThis (Vite re-evaluates modules on HMR)
const SERVER_KEY = Symbol.for('orimora.collabServer');
const WSS_KEY = Symbol.for('orimora.collabWss');

/**
 * Returns the singleton Hocuspocus Server instance.
 * The server is configured but never calls listen() -- WebSocket upgrades
 * are handled externally by the Vite plugin (dev) or custom server entry (prod).
 */
export function getCollaborationServer(): Server {
	const g = globalThis as Record<symbol, unknown>;
	if (g[SERVER_KEY]) return g[SERVER_KEY] as Server;

	const db = getDb();

	const server = new Server({
		debounce: 2000,
		maxDebounce: 10000,
		quiet: true,

		async onAuthenticate(data: onAuthenticatePayload) {
			try {
				const cookieHeader = data.requestHeaders.get('cookie') ?? undefined;
				logger.debug('Collab onAuthenticate', {
					documentName: data.documentName,
					hasCookie: !!cookieHeader,
				});
				const sessionId = parseSessionCookie(cookieHeader);

				if (!sessionId) {
					logger.warn('Collab auth failed: no session cookie');
					throw new CollabAuthRejection('No session cookie');
				}

				const result = await db
					.select({
						sessionId: sessions.id,
						userId: sessions.userId,
						expiresAt: sessions.expiresAt,
						authMethod: sessions.authMethod,
						user: {
							id: users.id,
							name: users.name,
							teamId: users.teamId,
							isSystemAdmin: users.isSystemAdmin,
							suspendedAt: users.suspendedAt,
						},
					})
					.from(sessions)
					.innerJoin(users, eq(sessions.userId, users.id))
					.where(eq(sessions.id, sessionId))
					.limit(1);

				const row = result[0];
				if (!row || row.expiresAt < new Date()) {
					logger.warn('Collab auth failed: invalid or expired session');
					throw new CollabAuthRejection('Invalid or expired session');
				}
				// A3-H-5: a suspended/deprovisioned user must not open new editing
				// sockets — the cookie-session HTTP path checks suspendedAt, the
				// collab upgrade did not.
				if (row.user.suspendedAt) {
					logger.warn('Collab auth failed: user suspended', { userId: row.user.id });
					throw new CollabAuthRejection('User suspended');
				}
				if (!row.user.teamId) {
					logger.warn('Collab auth failed: user has no team', { userId: row.user.id });
					throw new CollabAuthRejection('User has no team');
				}

				const docId = data.documentName;
				const teamId = row.user.teamId;

				// A3-M-2: team-enforced MFA is a HARD gate, but it lived only in the
				// HTTP `mfaEnforcementHandle` — the collab WebSocket upgrade bypassed
				// it, so a factor-less user in an enforce-MFA team could still edit via
				// the socket. Apply the same `isMfaGateBlocking` predicate here.
				const [teamRow] = await db
					.select({ enforceMfa: teams.enforceMfa })
					.from(teams)
					.where(eq(teams.id, teamId))
					.limit(1);
				if (
					teamRow?.enforceMfa &&
					(await isMfaGateBlocking(db, {
						enforceMfa: true,
						userId: row.user.id,
						authMethod: row.authMethod ?? null,
					}))
				) {
					logger.warn('Collab auth failed: MFA enrollment required', {
						userId: row.user.id,
					});
					throw new CollabAuthRejection('MFA enrollment required');
				}

				// ADR 0003 § 7 — replace the ad-hoc team-equality + cap check with
				// `assertResourceAccess`. This unifies team-isolation, ACL,
				// owner-bypass and capability gating with the rest of the app.
				//
				// Two-step gate:
				//   1) Try `write` + `document.create` → editor can edit (readOnly = false).
				//   2) On NO_PERMISSION / NO_CAPABILITY, fall back to `read` (no cap)
				//      → viewer joins with readOnly = true (still sees cursors, can't edit).
				//   3) NOT_FOUND or any other failure → reject the connection.
				//
				// Closes F-07-001 (no per-doc permission for collab).
				const capabilities = row.user.isSystemAdmin
					? new Set<never>()
					: await loadUserCapabilities(db, row.user.id, teamId);
				const actor: ServiceActor = {
					userId: row.user.id,
					teamId,
					isSystemAdmin: row.user.isSystemAdmin ?? false,
					capabilities,
				};

				let readOnly: boolean;
				try {
					await assertResourceAccess(
						db,
						actor,
						{ kind: 'document', id: docId },
						'write',
						{
							capability: 'document.create',
						}
					);
					readOnly = false;
				} catch (writeErr) {
					if (
						writeErr instanceof AccessDeniedError &&
						(writeErr.code === 'NO_PERMISSION' || writeErr.code === 'NO_CAPABILITY')
					) {
						try {
							await assertResourceAccess(
								db,
								actor,
								{ kind: 'document', id: docId },
								'read'
							);
							readOnly = true;
						} catch (readErr) {
							logger.warn('Collab auth failed: read also denied', {
								userId: row.user.id,
								docId,
								code:
									readErr instanceof AccessDeniedError ? readErr.code : 'UNKNOWN',
							});
							throw new CollabAuthRejection('Document not found or access denied');
						}
					} else {
						logger.warn('Collab auth failed: assertResourceAccess rejected', {
							userId: row.user.id,
							docId,
							code: writeErr instanceof AccessDeniedError ? writeErr.code : 'UNKNOWN',
						});
						throw new CollabAuthRejection('Document not found or access denied');
					}
				}

				data.connectionConfig.readOnly = readOnly;
				logger.info('Collab auth success', { userId: row.user.id, docId, readOnly });

				return {
					user: {
						id: row.user.id,
						name: row.user.name,
						color: userIdToColor(row.user.id),
					},
				};
			} catch (err) {
				// Routine auth-rejects already produced a `logger.warn(...)`
				// at the rejection site with the relevant context. Re-logging
				// them here as `error` would just spam ops dashboards (each
				// reconnect of an unauthenticated tab triggers one) and dump
				// useless stack traces. Hocuspocus still needs the throw to
				// reject the connection — re-throw without a second log.
				if (err instanceof CollabAuthRejection) {
					throw err;
				}
				logger.error('Collab onAuthenticate unexpected error', {
					error: err instanceof Error ? err.message : String(err),
					stack: err instanceof Error ? err.stack : undefined,
				});
				throw err;
			}
		},

		// A3-M-12: track each live socket by userId so suspend/delete/revoke can
		// force-close them. `context` is the object returned by onAuthenticate.
		async connected(data) {
			const userId = (data.context as { user?: { id?: string } } | undefined)?.user?.id;
			if (userId) registerCollabConnection(userId, data.socketId, data.connection);
		},

		async onDisconnect(data) {
			const userId = (data.context as { user?: { id?: string } } | undefined)?.user?.id;
			if (userId) unregisterCollabConnection(userId, data.socketId);
		},

		extensions: [
			new Database({
				async fetch(payload: fetchPayload) {
					return loadCollabInitialState(db, payload.documentName);
				},

				async store(payload: storePayload) {
					const buf = Buffer.from(payload.state);

					// F-07-004: pre-INSERT size guard. The DB constraint
					// `yjs_documents_state_max_size` is the second line of
					// defence — this branch keeps a malicious update from
					// even reaching the round-trip and prevents a noisy
					// constraint-violation in the Postgres log per write.
					const sizeCheck = await persistYState(db, payload.documentName, buf);
					if (!sizeCheck.ok) {
						logger.warn('Yjs state exceeds size limit, dropping update', {
							documentId: payload.documentName,
							sizeBytes: sizeCheck.size,
							limitBytes: sizeCheck.limit,
						});
						return;
					}

					// C2: mirror the live Yjs state into the canonical `documents.content`
					// so readers (export, git-mirror, search, attachment GC) never act on
					// stale content. Best-effort: the binary state above is already safely
					// persisted, so a mirror failure must not fail the store.
					try {
						await mirrorYStateToDocumentContent(
							db,
							payload.documentName,
							payload.document
						);
					} catch (err) {
						logger.error('Failed to mirror Yjs state to documents.content', {
							documentId: payload.documentName,
							error: err,
						});
					}

					// Collaborative history (Option C): record the editor's delta since
					// the last logged state, attributed to the storing user. Best-effort —
					// the CRDT state is already safely persisted, so a history failure must
					// not fail the store. Diffs against the DB log, so it never double-counts
					// changes the Body-Command Port already recorded.
					try {
						await captureEditorUpdate(
							db,
							payload.documentName,
							payload.document,
							payload.lastContext
						);
					} catch (err) {
						logger.error('Failed to capture editor update into history log', {
							documentId: payload.documentName,
							error: err,
						});
					}
				},
			}),

			new Throttle({
				throttle: config.collabMaxConnections,
				banTime: 5,
			}),
		],
	});

	g[SERVER_KEY] = server;
	logger.info('Collaboration server initialized (no-listen mode)');
	return server;
}

function getWss(): WebSocketServer {
	const g = globalThis as Record<symbol, unknown>;
	if (g[WSS_KEY]) return g[WSS_KEY] as WebSocketServer;

	// L-6: cap a single inbound frame. Without this, a Yjs update larger than the
	// per-document persistence ceiling (`collabMaxYjsStateBytes`, default 8 MiB)
	// would still be decoded + applied in memory and broadcast before the storage
	// guard dropped it. `maxPayload` makes `ws` reject (and close) oversized frames
	// before they are buffered. Add headroom over the state ceiling for protocol
	// overhead so legitimate near-max updates are not falsely rejected.
	const wss = new WebSocketServer({
		noServer: true,
		maxPayload: config.collabMaxYjsStateBytes + 1024 * 1024,
	});
	g[WSS_KEY] = wss;
	return wss;
}

/**
 * Writes a minimal HTTP error response on the raw socket and tears it
 * down. Used for upgrade-time rejections that must happen BEFORE
 * `wss.handleUpgrade` (since at that point the socket is still in plain
 * HTTP mode — there is no WebSocket frame protocol yet).
 *
 * The response intentionally contains no body and `Connection: close` so
 * a misbehaving client cannot keep the connection open or read sensitive
 * headers.
 */
function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
	if (!socket.writable) {
		try {
			socket.destroy();
		} catch {
			/* socket already gone */
		}
		return;
	}
	try {
		socket.write(
			`HTTP/1.1 ${status} ${reason}\r\n` +
				`Connection: close\r\n` +
				`Content-Length: 0\r\n\r\n`
		);
	} catch {
		/* write may fail if peer already disconnected — fall through to destroy */
	}
	socket.destroy();
}

/**
 * Handles a WebSocket upgrade request for the collaboration endpoint.
 * Called from the Vite plugin (dev) or custom server entry (prod)
 * when an HTTP upgrade request targets the /collab path.
 *
 * Defense layers (top to bottom — fail-fast):
 *   1. **Origin allowlist** (closes F-07-002 / CSWSH). WebSocket
 *      handshakes bypass CORS and SameSite cookies are NOT enforced for
 *      the WS upgrade, so the only browser-side defense against
 *      cross-site WebSocket hijacking is server-side Origin validation
 *      against an allowlist. Missing / unknown Origin → 403 + close.
 *   2. **Hocuspocus `onAuthenticate`** (closes F-07-001). Per-doc ACL
 *      via `assertResourceAccess` runs once the WS handshake completes;
 *      that handler sees the validated origin's session cookie.
 */
export function handleCollabUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
	const origin = request.headers.origin;
	if (!isAllowedOrigin(origin)) {
		logger.warn('Collab upgrade rejected: disallowed Origin (CSWSH defense)', {
			origin: origin ?? '(missing)',
			url: request.url,
		});
		rejectUpgrade(socket, 403, 'Forbidden');
		return;
	}

	logger.debug('handleCollabUpgrade called', {
		url: request.url,
		origin,
		socketWritable: socket.writable,
	});
	const wss = getWss();
	const server = getCollaborationServer();

	wss.handleUpgrade(request, socket, head, (ws) => {
		logger.debug('WebSocket upgrade complete, passing to Hocuspocus');

		/*
		 * BREAKING CHANGE in Hocuspocus v4:
		 *
		 * In v3, `handleConnection(ws, request)` internally registered
		 * `ws.on('message', clientConnection.handleMessage)` and
		 * `ws.on('close', clientConnection.handleClose)`. v4 dropped this
		 * built-in wiring — only the bundled `crossws` adapter
		 * (`Server.createWsAdapter()`) does it now. Plain `ws` integrations
		 * are responsible for piping events into the ClientConnection
		 * themselves.
		 *
		 * Symptom of the missing wiring: the WS upgrade succeeds, the
		 * client sends AuthMessage + SyncStep1 + Awareness, the server
		 * receives those bytes at the socket layer but the Hocuspocus
		 * pipeline never sees them — onAuthenticate / onLoadDocument /
		 * Database.fetch all stay silent, and the client editor is
		 * stuck empty waiting for a sync reply that never comes.
		 */
		const clientConnection = server.hocuspocus.handleConnection(ws, toWebRequest(request));

		ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
			let bytes: Uint8Array;
			if (data instanceof ArrayBuffer) {
				bytes = new Uint8Array(data);
			} else if (Array.isArray(data)) {
				bytes = new Uint8Array(Buffer.concat(data));
			} else {
				// `data` is a Node Buffer — it already IS a Uint8Array view,
				// but lib0/decoding's `readVarString` mis-decodes pooled
				// Buffers whose underlying ArrayBuffer extends beyond the
				// frame. Slice to a tight Uint8Array to be safe.
				bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
			}
			(
				clientConnection as unknown as { handleMessage: (b: Uint8Array) => void }
			).handleMessage(bytes);
		});

		ws.on('close', (code: number, reason: Buffer) => {
			(
				clientConnection as unknown as {
					handleClose: (e: { code: number; reason: string }) => void;
				}
			).handleClose({
				code: code ?? 1000,
				reason: reason?.toString('utf8') ?? '',
			});
		});

		ws.on('error', (err: Error) => {
			logger.warn('Collab WebSocket error', { error: err.message });
		});
	});
}
