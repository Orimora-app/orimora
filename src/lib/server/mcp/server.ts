/**
 * MCP Server factory – shared between stdio entrypoint and HTTP route.
 *
 * Creates a configured McpServer instance with all Orimora tools and resources
 * registered. The caller is responsible for connecting a transport.
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { DbOrTx } from '$lib/server/db';
import { hasScope, type ValidatedApiKey } from '$lib/server/services/api-keys';
import { searchDocuments } from '$lib/server/services/search';
import {
	createDocument,
	updateDocument,
	deleteDocument,
	restoreDocument,
} from '$lib/server/services/documents';
import { listDocuments, findDocument, countDocuments } from '$lib/server/services/document-queries';
import { moveDocument } from '$lib/server/services/document-tree';
import { copyDocument } from '$lib/server/services/document-copy';
import { getDocumentBreadcrumb } from '$lib/server/services/document-breadcrumb';
import {
	DOCUMENT_IS_COLLABORATIVE,
	DOCUMENT_IS_COLLABORATIVE_MESSAGE,
} from '$lib/server/collaboration/collab-state';
import {
	createGuardedLegacyBodyService,
	type McpBodyService,
	type BodyWriteOutcome,
} from '$lib/server/mcp/body-service';
import {
	emitDocumentCreated,
	emitDocumentContentUpdated,
} from '$lib/server/services/document-events';
import { dispatchDocumentUpdatedForActor } from '$lib/server/services/notify';
import type { ServiceActor } from '$lib/server/services/access-control';
import {
	canReadDocument,
	canAccessCollection,
	serviceActorForApiKey,
} from '$lib/server/services/access-control';
import { listCollections, findCollection } from '$lib/server/services/collections';
import {
	listVisibleTags,
	listDocumentTags,
	listTagsForDocuments,
	addTagToDocument,
	removeTagFromDocument,
	createTag,
} from '$lib/server/services/tags';
import {
	quickCapture as brainQuickCapture,
	journalAppend as brainJournalAppend,
	recentActivity as brainRecentActivity,
} from '$lib/server/mcp/brain-tools';
import {
	loadAccessMap,
	resolveCollectionAccess,
	resolveDocumentAccess,
	filterCollections,
	filterDocuments,
	canRead,
	canWrite,
	type AccessMap,
} from '$lib/server/services/api-key-access';
import {
	markdownToTiptapJson,
	tiptapJsonToMarkdown,
	tiptapJsonToPlainText,
} from '$lib/utils/markdown';
import { findLossyNodes, lossyReplaceMessage } from './markdown-fidelity';
import { logMcpMutation } from './audit-mcp';
import { getCachedAccessMap } from './access-map-store';
import {
	storeImageAttachment,
	decodeBase64Image,
	fetchImageBytes,
	AttachmentValidationError,
	type StoreImageAttachmentResult,
} from '$lib/server/services/attachments';
import { QuotaExceededError } from '$lib/server/services/storage-quota';
import { SsrfError } from '$lib/server/utils/ssrf';

function jsonText(data: unknown): { type: 'text'; text: string } {
	return { type: 'text' as const, text: JSON.stringify(data, null, 2) };
}

/** Standard MCP tool-error envelope. */
function toolError(text: string) {
	return { content: [{ type: 'text' as const, text }], isError: true as const };
}

/**
 * Stage 0 guard envelope (audit/2026-06-27-mcp-collab-write-yjs-design.md):
 * external body write blocked on a collaboratively edited document. Mirrors the
 * machine-readable `{ status, code, message }` shape used by HEADING_NOT_FOUND.
 */
function collaborativeToolError() {
	return {
		content: [
			jsonText({
				status: 'error',
				code: DOCUMENT_IS_COLLABORATIVE,
				message: DOCUMENT_IS_COLLABORATIVE_MESSAGE,
			}),
		],
		isError: true as const,
	};
}

/**
 * Maps a non-ok body-write outcome to its MCP error envelope; returns null on
 * success. Pure — callers fire their own update events after a null result.
 */
function bodyErrorEnvelope(outcome: BodyWriteOutcome) {
	switch (outcome.status) {
		case 'ok':
			return null;
		case 'collaborative':
			return collaborativeToolError();
		case 'not_found':
			return toolError('Document not found');
		case 'heading_not_found':
			return {
				content: [
					jsonText({
						status: 'error',
						code: 'HEADING_NOT_FOUND',
						message:
							'No heading found matching the requested text. Use append_to_document as a fallback, or check get_document for the exact heading text.',
					}),
				],
				isError: true as const,
			};
	}
}

/**
 * Resolves Markdown (preferred) or plain-text input into the two storage columns
 * the editor expects: TipTap JSON `content` and plain `text`. If neither input is
 * given, returns `undefined` for both so the caller can decide the default.
 */
function resolveDocumentBody(input: { markdown?: string; text?: string }): {
	content: Record<string, unknown> | undefined;
	text: string | undefined;
} {
	if (typeof input.markdown === 'string' && input.markdown.trim() !== '') {
		const content = markdownToTiptapJson(input.markdown) as Record<string, unknown>;
		const plain = tiptapJsonToPlainText(content);
		return { content, text: plain };
	}
	if (typeof input.text === 'string' && input.text !== '') {
		const content = markdownToTiptapJson(input.text) as Record<string, unknown>;
		return { content, text: input.text };
	}
	return { content: undefined, text: undefined };
}

export interface McpServerContext {
	server: McpServer;
	auth: ValidatedApiKey;
	accessMap: AccessMap;
}

/**
 * Creates a fully-configured MCP server with all tools and resources.
 * The returned server is NOT yet connected to a transport – call `server.connect(transport)`.
 */
export async function createMcpServer(
	db: DbOrTx,
	auth: ValidatedApiKey,
	opts?: { bodyService?: McpBodyService }
): Promise<McpServerContext> {
	// F-08-007: pull initial AccessMap through the per-process cache so
	// repeated MCP requests for the same API key share one map for up to
	// 60 s. The pre-fix closure-cache below (`cachedAccessMap`) was useless
	// because it died with each request.
	const accessMap = await getCachedAccessMap(auth.teamId, auth.id, () => loadAccessMap(db, auth));

	// ADR 0003 § 7 / ADR 0004 — the API-key owner's actor carries the owner's
	// CURRENT capabilities so capability-gated services enforce them (the key
	// cannot grant more than its owner has; scope + accessMap restrict further).
	// Shared with REST v1 + the internal RPC via serviceActorForApiKey so all
	// API-key surfaces authorize identically.
	const actor: ServiceActor = await serviceActorForApiKey(db, auth);

	// Transport-aware body writer: HTTP-MCP injects the in-process Port service;
	// stdio defaults to the guarded-legacy service (no second Hocuspocus). See
	// audit/2026-06-27-mcp-collab-write-yjs-design.md (E2).
	const bodyService = opts?.bodyService ?? createGuardedLegacyBodyService(db);

	function requireScope(scope: 'read' | 'write' | 'admin'): void {
		if (!hasScope(auth, scope)) {
			throw new Error(`API key lacks required scope: ${scope}`);
		}
	}

	// In-tool refresh path delegates to the same per-process cache. After
	// F-08-007 there is no per-request closure variable left to maintain;
	// the store handles TTL bookkeeping.
	async function getAccessMap(): Promise<AccessMap> {
		return getCachedAccessMap(auth.teamId, auth.id, () => loadAccessMap(db, auth));
	}

	const server = new McpServer({
		name: 'orimora',
		version: '2.0.0',
	});

	// ── Tools ──────────────────────────────────────────────────────

	server.registerTool(
		'search_documents',
		{
			title: 'Search Documents',
			description:
				'Full-text + fuzzy search across all team documents. Returns matching documents with snippets.',
			inputSchema: z.object({
				query: z.string().describe('Search query text'),
				collectionId: z
					.string()
					.uuid()
					.optional()
					.describe('Limit search to a specific collection'),
				tagName: z.string().optional().describe('Filter by tag name'),
				status: z
					.enum(['published', 'draft'])
					.optional()
					.describe('Filter by publish status'),
				limit: z
					.number()
					.int()
					.min(1)
					.max(50)
					.optional()
					.describe('Max results (default 20)'),
			}),
		},
		async ({ query, collectionId, tagName, status, limit }) => {
			requireScope('read');
			const am = await getAccessMap();

			if (collectionId && !canRead(resolveCollectionAccess(am, collectionId))) {
				return { content: [jsonText({ count: 0, results: [] })] };
			}

			// A3-H-14: enforce BOTH layers — the API-key scope (filterDocuments
			// below) AND the key owner's restricted-collection ACL (access: actor).
			// The AccessMap models only key scope, not collection membership.
			let results = await searchDocuments(db, auth.teamId, query, {
				collectionId,
				tagName,
				status,
				limit,
				access: actor,
			});

			results = filterDocuments(am, results);

			return {
				content: [
					jsonText({
						count: results.length,
						results: results.map((r) => ({
							id: r.id,
							title: r.title,
							emoji: r.emoji,
							collectionId: r.collectionId,
							collectionName: r.collectionName,
							snippet: r.snippet?.replace(/<\/?mark>/g, '**'),
							updatedAt: r.updatedAt.toISOString(),
						})),
					}),
				],
			};
		}
	);

	server.registerTool(
		'list_collections',
		{
			title: 'List Collections',
			description:
				'Lists all collections accessible to this API key. Each entry includes canWrite — use it to decide where new documents may be created.',
			inputSchema: z.object({}),
		},
		async () => {
			requireScope('read');
			const am = await getAccessMap();
			let collections = await listCollections(db, auth.teamId);
			collections = filterCollections(am, collections);
			return {
				content: [
					jsonText({
						count: collections.length,
						collections: collections.map((c) => ({
							id: c.id,
							name: c.name,
							description: c.description,
							icon: c.icon,
							color: c.color,
							canWrite: canWrite(resolveCollectionAccess(am, c.id)),
						})),
					}),
				],
			};
		}
	);

	server.registerTool(
		'list_documents',
		{
			title: 'List Documents',
			description:
				'Lists documents, optionally filtered by collection. Returns title, ID, and metadata.',
			inputSchema: z.object({
				collectionId: z.string().uuid().optional().describe('Filter by collection ID'),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe('Max results (default 50)'),
				offset: z.number().int().min(0).optional().describe('Pagination offset'),
			}),
		},
		async ({ collectionId, limit, offset }) => {
			requireScope('read');
			const am = await getAccessMap();

			if (collectionId && !canRead(resolveCollectionAccess(am, collectionId))) {
				return { content: [jsonText({ total: 0, count: 0, documents: [] })] };
			}

			// A3-H-14: both layers — key scope (filterDocuments) AND owner ACL.
			let docs = await listDocuments(db, auth.teamId, {
				collectionId,
				limit: limit ?? 50,
				offset: offset ?? 0,
				recent: true,
				access: actor,
			});

			docs = filterDocuments(am, docs);

			const rawTotal = await countDocuments(db, auth.teamId, { collectionId, access: actor });
			const total = am.restrictedMode ? docs.length : rawTotal;
			return {
				content: [
					jsonText({
						total,
						count: docs.length,
						documents: docs.map((d) => ({
							id: d.id,
							title: d.title,
							emoji: d.emoji,
							collectionId: d.collectionId,
							publishedAt: d.publishedAt?.toISOString() ?? null,
							updatedAt: d.updatedAt.toISOString(),
						})),
					}),
				],
			};
		}
	);

	server.registerTool(
		'get_document',
		{
			title: 'Get Document',
			description:
				'Retrieves a single document by ID. Body is returned as Markdown (no TipTap/ProseMirror JSON). Includes canWrite so the client knows whether update_document is allowed.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID'),
			}),
		},
		async ({ id }) => {
			requireScope('read');
			const am = await getAccessMap();
			const doc = await findDocument(db, id, auth.teamId);
			if (!doc) {
				return {
					content: [{ type: 'text' as const, text: 'Document not found' }],
					isError: true,
				};
			}
			const access = resolveDocumentAccess(am, doc.id, doc.collectionId);
			// A3-H-14: both layers — the API-key scope (canRead below) AND the
			// owner's restricted-collection ACL (canReadDocument). The AccessMap
			// alone grants a default key read of everything in the team.
			if (!canRead(access) || !(await canReadDocument(db, actor, doc))) {
				return {
					content: [{ type: 'text' as const, text: 'Document not found' }],
					isError: true,
				};
			}
			const [breadcrumb, docTags, collection] = await Promise.all([
				getDocumentBreadcrumb(db, id, auth.teamId, actor),
				listDocumentTags(db, id, auth.teamId),
				doc.collectionId ? findCollection(db, doc.collectionId, auth.teamId) : null,
			]);
			const markdown = doc.content
				? tiptapJsonToMarkdown(doc.content as object)
				: (doc.text ?? '');
			// MCP-A: disclose what the Markdown above cannot represent, so a client
			// knows a full-body replace would destroy it.
			const lossyNodes = findLossyNodes(doc.content);
			return {
				content: [
					jsonText({
						id: doc.id,
						title: doc.title,
						emoji: doc.emoji,
						markdown,
						bodyFidelity: {
							markdownLossless: lossyNodes.length === 0,
							unsupportedInMarkdown: lossyNodes,
						},
						// MCP-C: pass this back as expectedBodyVersion to detect
						// concurrent body changes before overwriting them.
						bodyVersion: doc.bodyVersion,
						collectionId: doc.collectionId,
						collectionName: collection?.name ?? null,
						canWrite: canWrite(access),
						createdById: doc.createdById,
						lastModifiedByName: doc.lastModifiedByName,
						publishedAt: doc.publishedAt?.toISOString() ?? null,
						createdAt: doc.createdAt.toISOString(),
						updatedAt: doc.updatedAt.toISOString(),
						revision: doc.revision,
						breadcrumb: breadcrumb.map((b) => b.title),
						tags: docTags.map((t) => t.name),
					}),
				],
			};
		}
	);

	server.registerTool(
		'list_tags',
		{
			title: 'List Tags',
			description: 'Lists all tags in the team workspace with document count per tag.',
			inputSchema: z.object({}),
		},
		async () => {
			requireScope('read');
			const am = await getAccessMap();

			if (am.restrictedMode) {
				let docs = await listDocuments(db, auth.teamId, { limit: 10000, access: actor });
				docs = filterDocuments(am, docs);
				if (docs.length === 0) {
					return { content: [jsonText({ count: 0, tags: [] })] };
				}
				const visibleTags = await listTagsForDocuments(
					db,
					auth.teamId,
					docs.map((d) => d.id)
				);
				return {
					content: [
						jsonText({
							count: visibleTags.length,
							tags: visibleTags.map((t) => ({
								id: t.id,
								name: t.name,
								color: t.color,
								documentCount: t.documentCount,
							})),
						}),
					],
				};
			}

			// F-03-033: actor-scoped variant filters restricted tag names
			// out of the API-key owner's view (cap+ACL enforced inside
			// the service). API-key scope further restricts the API
			// surface — here `read`, which is sufficient for tag listing.
			const tags = await listVisibleTags(db, actor);
			return {
				content: [
					jsonText({
						count: tags.length,
						tags: tags.map((t) => ({
							id: t.id,
							name: t.name,
							color: t.color,
							documentCount: Number(t.documentCount),
						})),
					}),
				],
			};
		}
	);

	// ── Write Tools ────────────────────────────────────────────────

	server.registerTool(
		'assign_tags',
		{
			title: 'Assign Tags',
			description:
				'Adds one or more tags to a document (ADDITIVE — existing tags are kept; this never replaces the tag set). Tags are given by name: an existing visible tag is reused, otherwise a new tag is created (needs tag-create permission). Idempotent — assigning an already-present tag is a no-op. Use list_tags to discover existing names. Requires write scope and write access to the document.',
			inputSchema: z.object({
				documentId: z.string().uuid().describe('Document to tag'),
				tags: z
					.array(z.string().min(1))
					.min(1)
					.max(50)
					.describe('Tag names to add (existing reused, unknown created)'),
			}),
		},
		async ({ documentId, tags }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(documentId);
			if (loaded.error) return { content: [loaded.error], isError: true };

			const applied: string[] = [];
			const failed: Array<{ tag: string; reason: string }> = [];
			for (const name of tags) {
				try {
					const tagId = await resolveTagIdByName(name, true);
					if (!tagId) {
						failed.push({ tag: name, reason: 'could not resolve or create tag' });
						continue;
					}
					await addTagToDocument(db, actor, documentId, tagId);
					applied.push(name.trim());
				} catch (err) {
					failed.push({
						tag: name,
						reason: err instanceof Error ? err.message : 'error',
					});
				}
			}

			if (applied.length === 0 && failed.length > 0) {
				return toolError(
					`No tags assigned. ${failed.map((f) => `${f.tag}: ${f.reason}`).join('; ')}`
				);
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'assign_tags',
				action: 'document.update',
				resourceId: documentId,
				metadata: { assigned: applied },
			});

			const current = await listDocumentTags(db, documentId, auth.teamId);
			return {
				content: [
					jsonText({
						status: 'assigned',
						documentId,
						applied,
						failed,
						tags: current.map((t) => t.name),
					}),
				],
			};
		}
	);

	server.registerTool(
		'remove_tags',
		{
			title: 'Remove Tags',
			description:
				'Removes one or more tags from a document by name. Idempotent — removing a tag the document does not have (or a name that does not exist) is a no-op. Does not delete the tag itself. Requires write scope and write access to the document.',
			inputSchema: z.object({
				documentId: z.string().uuid().describe('Document to untag'),
				tags: z.array(z.string().min(1)).min(1).max(50).describe('Tag names to remove'),
			}),
		},
		async ({ documentId, tags }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(documentId);
			if (loaded.error) return { content: [loaded.error], isError: true };

			const removed: string[] = [];
			const failed: Array<{ tag: string; reason: string }> = [];
			for (const name of tags) {
				try {
					const tagId = await resolveTagIdByName(name, false);
					if (!tagId) continue; // unknown name → nothing to remove (idempotent)
					const r = await removeTagFromDocument(db, actor, documentId, tagId);
					if (r) removed.push(name.trim());
				} catch (err) {
					failed.push({
						tag: name,
						reason: err instanceof Error ? err.message : 'error',
					});
				}
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'remove_tags',
				action: 'document.update',
				resourceId: documentId,
				metadata: { removed },
			});

			const current = await listDocumentTags(db, documentId, auth.teamId);
			return {
				content: [
					jsonText({
						status: 'removed',
						documentId,
						removed,
						failed,
						tags: current.map((t) => t.name),
					}),
				],
			};
		}
	);

	server.registerTool(
		'restore_document',
		{
			title: 'Restore Document',
			description:
				'Restores a soft-deleted (trashed) document back to its collection — the inverse of delete_document. No-op if the document is not in the trash. Requires write scope and write access to the document.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to restore from trash'),
			}),
		},
		async ({ id }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(id);
			if (loaded.error) return { content: [loaded.error], isError: true };
			if (!loaded.doc.deletedAt) {
				return {
					content: [jsonText({ status: 'not_in_trash', id })],
				};
			}

			const restored = await restoreDocument(db, actor, id);
			if (!restored) return toolError('Restore failed — document is not in the trash');

			await logMcpMutation({
				db,
				auth,
				tool: 'restore_document',
				action: 'document.restore',
				resourceId: id,
			});

			return { content: [jsonText({ status: 'restored', id: restored.id })] };
		}
	);

	server.registerTool(
		'create_document',
		{
			title: 'Create Document',
			description:
				'Creates a new document in the team workspace. ALWAYS pass the body as Markdown via the "markdown" field — the server converts it to the editor format. Do NOT send TipTap/ProseMirror JSON.',
			inputSchema: z.object({
				title: z.string().min(1).max(500).describe('Document title'),
				collectionId: z
					.string()
					.uuid()
					.optional()
					.describe(
						'Collection to place the document in. Must be a collection where canWrite=true (see list_collections).'
					),
				parentDocumentId: z
					.string()
					.uuid()
					.optional()
					.describe('Parent document ID for nesting'),
				markdown: z
					.string()
					.optional()
					.describe(
						'Document body as GitHub-flavored Markdown. Preferred input for any formatting (headings, lists, tables, code, links, footnotes via `[^1]` references + `[^1]: text` definitions). Converted to TipTap/ProseMirror by the server.'
					),
				text: z
					.string()
					.optional()
					.describe(
						'Plain-text body only. Use this ONLY for unformatted notes; for anything with structure use "markdown" instead.'
					),
				emoji: z.string().max(8).optional().describe('Emoji icon for the document'),
				templateId: z.string().uuid().optional().describe('Template ID to initialize from'),
				publish: z
					.boolean()
					.optional()
					.describe('Immediately publish the document (default: false)'),
			}),
		},
		async ({
			title,
			collectionId,
			parentDocumentId,
			markdown,
			text,
			emoji,
			templateId,
			publish,
		}) => {
			requireScope('write');
			const am = await getAccessMap();

			if (collectionId && !canWrite(resolveCollectionAccess(am, collectionId))) {
				return {
					content: [
						{ type: 'text' as const, text: 'API key cannot write to this collection' },
					],
					isError: true,
				};
			}

			const body = resolveDocumentBody({ markdown, text });

			const doc = await createDocument(db, {
				title,
				collectionId: collectionId ?? null,
				parentDocumentId: parentDocumentId ?? null,
				content: body.content,
				text: body.text,
				emoji: emoji ?? null,
				templateId,
				teamId: auth.teamId,
				createdById: auth.userId,
			});

			if (publish) {
				await updateDocument(db, actor, doc.id, {
					publishedAt: new Date(),
				});
			}

			// A3-H-21: fire the canonical create event so outbound webhooks +
			// folder git-mirror sync run for MCP-created docs (the delivery
			// worker re-loads the doc fresh, so a create in a mirrored folder
			// syncs too).
			emitDocumentCreated(db, auth.teamId, auth.userId, doc);

			await logMcpMutation({
				db,
				auth,
				tool: 'create_document',
				action: 'document.create',
				resourceId: doc.id,
				metadata: { collectionId: doc.collectionId, published: publish === true },
			});

			return {
				content: [
					jsonText({
						id: doc.id,
						title: doc.title,
						emoji: doc.emoji,
						collectionId: doc.collectionId,
						publishedAt: publish ? new Date().toISOString() : null,
						createdAt: doc.createdAt.toISOString(),
					}),
				],
			};
		}
	);

	server.registerTool(
		'upload_image',
		{
			title: 'Upload Image',
			description:
				"Uploads an image into the team's attachment storage and returns its URL plus a ready-to-insert Markdown snippet. Provide EITHER dataBase64 (raw image bytes) OR sourceUrl (an HTTPS URL the server fetches, SSRF-protected). The image is bound to documentId. Max 10 MB; allowed types: PNG, JPEG, GIF, WebP, AVIF, SVG — verified by file content, not just the extension; SVGs are sanitized server-side (scripts/event handlers/external references are stripped).",
			inputSchema: z.object({
				filename: z
					.string()
					.min(1)
					.max(255)
					.describe(
						'Filename including extension, e.g. "diagram.png". Determines the stored type when the fetched Content-Type is missing or ambiguous.'
					),
				documentId: z
					.string()
					.uuid()
					.describe(
						'Document this image belongs to. Required — the API key must have write access to it; used for attachment cleanup.'
					),
				sourceUrl: z
					.string()
					.url()
					.optional()
					.describe(
						'HTTPS URL to fetch the image from (server-side, SSRF-protected). Provide EITHER sourceUrl OR dataBase64.'
					),
				dataBase64: z
					.string()
					.optional()
					.describe(
						'Base64-encoded image bytes (a bare base64 string or a full data: URL). Provide EITHER dataBase64 OR sourceUrl. Max 10 MB decoded.'
					),
			}),
		},
		async ({ filename, documentId, sourceUrl, dataBase64 }) => {
			requireScope('write');

			// Exactly one input source. (Validated here rather than via a Zod
			// refinement so the inputSchema stays a plain object for the SDK.)
			if (Boolean(sourceUrl) === Boolean(dataBase64)) {
				return {
					content: [
						{
							type: 'text' as const,
							text: 'Provide exactly one of sourceUrl or dataBase64',
						},
					],
					isError: true,
				};
			}

			const am = await getAccessMap();
			const existing = await findDocument(db, documentId, auth.teamId);
			if (!existing) {
				return {
					content: [{ type: 'text' as const, text: 'Document not found' }],
					isError: true,
				};
			}
			if (!canWrite(resolveDocumentAccess(am, documentId, existing.collectionId))) {
				return {
					content: [
						{ type: 'text' as const, text: 'API key cannot write to this document' },
					],
					isError: true,
				};
			}

			let bytes: Buffer;
			let declaredMime: string | undefined;
			try {
				if (sourceUrl) {
					const fetched = await fetchImageBytes(sourceUrl);
					bytes = fetched.bytes;
					declaredMime = fetched.contentType || undefined;
				} else {
					bytes = decodeBase64Image(dataBase64!);
					declaredMime = undefined;
				}
			} catch (err) {
				if (err instanceof SsrfError) {
					return {
						content: [
							{
								type: 'text' as const,
								text: `Refused to fetch image: ${err.message}`,
							},
						],
						isError: true,
					};
				}
				if (err instanceof AttachmentValidationError) {
					return {
						content: [{ type: 'text' as const, text: err.message }],
						isError: true,
					};
				}
				return {
					content: [
						{
							type: 'text' as const,
							text: `Failed to obtain image: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}

			let result: StoreImageAttachmentResult;
			try {
				result = await storeImageAttachment({
					db,
					teamId: auth.teamId,
					userId: auth.userId,
					documentId,
					bytes,
					declaredMime,
					originalName: filename,
				});
			} catch (err) {
				if (err instanceof QuotaExceededError) {
					return {
						content: [
							{
								type: 'text' as const,
								text: `Storage quota exceeded: ${err.status.hint}`,
							},
						],
						isError: true,
					};
				}
				if (err instanceof AttachmentValidationError) {
					return {
						content: [{ type: 'text' as const, text: err.message }],
						isError: true,
					};
				}
				throw err;
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'upload_image',
				action: 'attachment.upload',
				resourceId: documentId,
				metadata: {
					attachmentId: result.id,
					url: result.url,
					source: sourceUrl ? 'url' : 'base64',
					contentType: result.contentType,
					size: result.size,
				},
			});

			return {
				content: [
					jsonText({
						id: result.id,
						url: result.url,
						name: result.name,
						contentType: result.contentType,
						size: result.size,
						markdown: `![${result.name}](${result.url})`,
					}),
				],
			};
		}
	);

	server.registerTool(
		'move_document',
		{
			title: 'Move Document',
			description:
				"Moves a document to a different collection and/or parent document (re-parents it in the tree). Pass collectionId or parentDocumentId as null to move to no-collection / top-level; omit a field to keep it (when only parentDocumentId is given, the document inherits that parent's collection). Cannot move a document into one of its own descendants.",
			inputSchema: z.object({
				id: z.string().uuid().describe('Document to move'),
				collectionId: z
					.string()
					.uuid()
					.nullable()
					.optional()
					.describe(
						'Target collection id, or null for no collection. Omit to keep/inherit.'
					),
				parentDocumentId: z
					.string()
					.uuid()
					.nullable()
					.optional()
					.describe(
						'Target parent document id, or null for top-level. Omit to keep the current parent.'
					),
			}),
		},
		async ({ id, collectionId, parentDocumentId }) => {
			requireScope('write');
			const am = await getAccessMap();

			const existing = await findDocument(db, id, auth.teamId);
			if (!existing) return toolError('Document not found');
			if (!canWrite(resolveDocumentAccess(am, id, existing.collectionId))) {
				return toolError('API key cannot write to this document');
			}
			// When a target collection is named, the key must be able to write there.
			if (collectionId != null && !canWrite(resolveCollectionAccess(am, collectionId))) {
				return toolError('API key cannot write to the target collection');
			}

			const moved = await moveDocument(db, actor, id, { collectionId, parentDocumentId });
			if (!moved) {
				return toolError(
					'Move failed: target collection/parent not found, in another team, or would create a cycle'
				);
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'move_document',
				action: 'document.move',
				resourceId: id,
				metadata: {
					collectionId: moved.collectionId,
					parentDocumentId: moved.parentDocumentId,
				},
			});

			return {
				content: [
					jsonText({
						id: moved.id,
						collectionId: moved.collectionId,
						parentDocumentId: moved.parentDocumentId,
					}),
				],
			};
		}
	);

	server.registerTool(
		'copy_document',
		{
			title: 'Copy Document',
			description:
				"Copies a document to a target location and returns the new document. Omit collectionId/parentDocumentId to copy alongside the source; set them (or null) to place the copy elsewhere. Set includeChildren=true to deep-copy the document's entire subtree of child documents.",
			inputSchema: z.object({
				id: z.string().uuid().describe('Document to copy'),
				collectionId: z
					.string()
					.uuid()
					.nullable()
					.optional()
					.describe(
						"Target collection; omit to use the source's, null for no collection."
					),
				parentDocumentId: z
					.string()
					.uuid()
					.nullable()
					.optional()
					.describe(
						'Target parent document; omit to copy alongside the source, null for top-level.'
					),
				title: z
					.string()
					.min(1)
					.max(500)
					.optional()
					.describe('Title for the copy; defaults to "<source title> (copy)".'),
				includeChildren: z
					.boolean()
					.optional()
					.describe(
						"Also copy the document's entire child-document subtree (default false)."
					),
			}),
		},
		async ({ id, collectionId, parentDocumentId, title, includeChildren }) => {
			requireScope('write');
			const am = await getAccessMap();

			const existing = await findDocument(db, id, auth.teamId);
			if (!existing) return toolError('Document not found');
			if (!canRead(resolveDocumentAccess(am, id, existing.collectionId))) {
				return toolError('API key cannot read this document');
			}
			// The copy lands in collectionId (or, if omitted, the source's) — require write there.
			const targetCollectionId =
				collectionId === undefined ? existing.collectionId : collectionId;
			if (
				targetCollectionId != null &&
				!canWrite(resolveCollectionAccess(am, targetCollectionId))
			) {
				return toolError('API key cannot write to the target collection');
			}

			const copy = await copyDocument(db, actor, id, {
				collectionId,
				parentDocumentId,
				title,
				includeChildren,
			});
			if (!copy) {
				return toolError(
					'Copy failed: target collection/parent not found, in another team, or (for a deep copy) inside the source subtree'
				);
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'copy_document',
				action: 'document.copy',
				resourceId: copy.id,
				metadata: {
					sourceId: id,
					collectionId: copy.collectionId,
					parentDocumentId: copy.parentDocumentId,
					includeChildren: includeChildren === true,
				},
			});

			return {
				content: [
					jsonText({
						id: copy.id,
						title: copy.title,
						collectionId: copy.collectionId,
						parentDocumentId: copy.parentDocumentId,
					}),
				],
			};
		}
	);

	server.registerTool(
		'list_documents_updated_since',
		{
			title: 'List Documents Updated Since',
			description:
				'Lists documents updated strictly after a given timestamp, newest first — for incremental sync. Returns id, title, collection, parent, status and updatedAt.',
			inputSchema: z.object({
				since: z
					.string()
					.describe(
						'ISO-8601 datetime (e.g. "2026-05-01T00:00:00Z"). Only documents with updatedAt after this are returned.'
					),
				collectionId: z
					.string()
					.uuid()
					.optional()
					.describe('Limit results to a single collection.'),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe('Max results (default 50, newest first).'),
			}),
		},
		async ({ since, collectionId, limit }) => {
			requireScope('read');
			const am = await getAccessMap();

			if (collectionId && !canRead(resolveCollectionAccess(am, collectionId))) {
				return { content: [jsonText({ count: 0, results: [] })] };
			}

			const sinceDate = new Date(since);
			if (Number.isNaN(sinceDate.getTime())) {
				return toolError('Invalid "since" — expected an ISO-8601 datetime');
			}

			let results = await listDocuments(db, auth.teamId, {
				updatedSince: sinceDate,
				collectionId,
				limit: limit ?? 50,
				access: actor,
			});
			results = filterDocuments(am, results);

			return {
				content: [
					jsonText({
						count: results.length,
						results: results.map((r) => ({
							id: r.id,
							title: r.title,
							emoji: r.emoji,
							collectionId: r.collectionId,
							parentDocumentId: r.parentDocumentId,
							status: r.publishedAt ? 'published' : 'draft',
							updatedAt: r.updatedAt.toISOString(),
						})),
					}),
				],
			};
		}
	);

	server.registerTool(
		'update_document',
		{
			title: 'Update Document',
			description:
				'Updates an existing document. For body changes pass the FULL new body as Markdown via "markdown" — the server converts it to the editor format. Do NOT send TipTap/ProseMirror JSON.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to update'),
				title: z.string().min(1).max(500).optional().describe('New title'),
				emoji: z.string().max(8).optional().describe('New emoji icon'),
				markdown: z
					.string()
					.optional()
					.describe(
						'New document body as GitHub-flavored Markdown. Replaces the existing body. Supports footnotes (`[^1]` references + `[^1]: text` definitions). Converted to TipTap/ProseMirror by the server.'
					),
				text: z
					.string()
					.optional()
					.describe(
						'New plain-text body. Use ONLY for unformatted notes; for structured content pass "markdown" instead.'
					),
				publish: z
					.boolean()
					.optional()
					.describe('Set to true to publish, false to unpublish'),
				fullWidth: z.boolean().optional().describe('Enable full-width layout'),
				force: z
					.boolean()
					.optional()
					.describe(
						'Accept a lossy body replace. Without it the server refuses to overwrite a body holding content Markdown cannot represent (callouts, math, comment anchors, mentions, embeds, underline).'
					),
				expectedBodyVersion: z
					.number()
					.int()
					.min(0)
					.optional()
					.describe(
						'Optimistic lock: the bodyVersion from your last get_document. The write is rejected if the body changed since. Best effort — editor keystrokes reach the counter after a short debounce (2-10s).'
					),
			}),
		},
		async ({
			id,
			title,
			emoji,
			markdown,
			text,
			publish,
			fullWidth,
			force,
			expectedBodyVersion,
		}) => {
			requireScope('write');
			const am = await getAccessMap();

			const existing = await findDocument(db, id, auth.teamId);
			if (!existing) {
				return {
					content: [{ type: 'text' as const, text: 'Document not found' }],
					isError: true,
				};
			}
			if (!canWrite(resolveDocumentAccess(am, id, existing.collectionId))) {
				return {
					content: [
						{
							type: 'text' as const,
							text: 'API key cannot write to this document',
						},
					],
					isError: true,
				};
			}

			const body = resolveDocumentBody({ markdown, text });
			// MCP-C: optimistic lock against the counter every write path bumps.
			if (
				expectedBodyVersion !== undefined &&
				body.content !== undefined &&
				existing.bodyVersion !== expectedBodyVersion
			) {
				return {
					content: [
						jsonText({
							status: 'error',
							code: 'BODY_VERSION_CONFLICT',
							message:
								'The document body changed since you read it. Re-read it with get_document and re-apply your change (patch_document avoids this class of conflict entirely).',
							expectedBodyVersion,
							actualBodyVersion: existing.bodyVersion,
						}),
					],
					isError: true,
				};
			}
			// MCP-A: a Markdown full-body replace silently drops every node type the
			// Markdown dialect cannot express — and the client never saw them, because
			// get_document serialises through the same dialect. Refuse unless forced.
			const lossyExisting =
				body.content !== undefined ? findLossyNodes(existing.content) : [];
			if (lossyExisting.length > 0 && force !== true) {
				return {
					content: [{ type: 'text' as const, text: lossyReplaceMessage(lossyExisting) }],
					isError: true,
				};
			}
			if (body.content !== undefined) {
				const outcome = await bodyService.replace(actor, id, body.content);
				const err = bodyErrorEnvelope(outcome);
				if (err) return err;
				// N-4: notify readers like the REST/v1 routes do.
				await dispatchDocumentUpdatedForActor(db, actor, id, true);
			}

			const metaUpdate: Record<string, unknown> = {};
			if (title !== undefined) metaUpdate.title = title;
			if (emoji !== undefined) metaUpdate.emoji = emoji;
			if (fullWidth !== undefined) metaUpdate.fullWidth = fullWidth;
			if (publish === true) metaUpdate.publishedAt = new Date();
			if (publish === false) metaUpdate.publishedAt = null;
			// lastModifiedById is stamped server-side by updateDocument from the actor (D-2).

			const hasMetaChanges =
				title !== undefined ||
				emoji !== undefined ||
				fullWidth !== undefined ||
				publish !== undefined;
			if (hasMetaChanges) {
				await updateDocument(
					db,
					actor,
					id,
					metaUpdate as Parameters<typeof updateDocument>[3]
				);
			}

			const updated = await findDocument(db, id, auth.teamId);
			// L-12: explicit guard instead of `updated!` — `findDocument` returns
			// null if the row vanished between the write and this re-read.
			if (!updated) {
				return {
					content: [{ type: 'text' as const, text: 'Document not found' }],
					isError: true,
				};
			}

			// A3-H-21: fire the canonical (debounced) update event so webhooks run
			// for MCP edits, just like the cookie/v1 write paths.
			if (body.content !== undefined || body.text !== undefined || hasMetaChanges) {
				emitDocumentContentUpdated(db, auth.teamId, auth.userId, id);
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'update_document',
				action: 'document.update',
				resourceId: id,
				metadata: {
					bodyChanged: body.content !== undefined || body.text !== undefined,
					metaChanged: hasMetaChanges,
					publish: publish ?? null,
					// MCP-A: record when a forced replace knowingly discarded nodes.
					forcedLossyReplace: lossyExisting.length > 0 ? lossyExisting : null,
				},
			});

			return {
				content: [
					jsonText({
						id: updated.id,
						title: updated.title,
						emoji: updated.emoji,
						collectionId: updated.collectionId,
						publishedAt: updated.publishedAt?.toISOString() ?? null,
						updatedAt: updated.updatedAt.toISOString(),
						revision: updated.revision,
						bodyVersion: updated.bodyVersion,
					}),
				],
			};
		}
	);

	/**
	 * Loads an existing document and enforces a write-access check.
	 * Returns `{ doc, error }` — when `error` is set the caller should return it directly.
	 */
	async function loadWritableDocument(
		id: string
	): Promise<
		| { doc: Awaited<ReturnType<typeof findDocument>> & object; error: null }
		| { doc: null; error: { type: 'text'; text: string } }
	> {
		const am = await getAccessMap();
		const doc = await findDocument(db, id, auth.teamId);
		if (!doc) {
			return { doc: null, error: { type: 'text' as const, text: 'Document not found' } };
		}
		if (!canWrite(resolveDocumentAccess(am, id, doc.collectionId))) {
			return {
				doc: null,
				error: { type: 'text' as const, text: 'API key cannot write to this document' },
			};
		}
		return { doc, error: null };
	}

	/**
	 * Resolves a tag name to its id. Prefers an existing visible tag (covers
	 * restricted tags the owner can see, needs only `tag.use`). Falls back to
	 * create-or-reuse when `createIfMissing` — which requires `tag.create`.
	 * Returns null when the name doesn't resolve and creation is not requested.
	 */
	async function resolveTagIdByName(
		name: string,
		createIfMissing: boolean
	): Promise<string | null> {
		const norm = name.trim().toLowerCase();
		if (!norm) return null;
		const visible = await listVisibleTags(db, actor);
		const hit = visible.find((t) => String(t.name).toLowerCase() === norm);
		if (hit) return hit.id;
		if (!createIfMissing) return null;
		const created = await createTag(db, actor, name.trim());
		return created.id;
	}

	server.registerTool(
		'delete_document',
		{
			title: 'Delete Document',
			description:
				'Soft-deletes a document (moves it to trash; restorable via the app). This is a two-step action: call first WITHOUT confirm=true to receive a preview, then call again with confirm=true to actually delete. Requires write scope and write access to the document.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to delete'),
				confirm: z
					.boolean()
					.optional()
					.describe(
						'Must be true to actually delete. When omitted or false, returns a preview (title, collection, body length) without deleting so the user can confirm.'
					),
			}),
		},
		async ({ id, confirm }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(id);
			if (loaded.error) {
				return { content: [loaded.error], isError: true };
			}
			const doc = loaded.doc;

			if (doc.deletedAt) {
				return {
					content: [
						jsonText({
							status: 'already_deleted',
							id: doc.id,
							deletedAt: doc.deletedAt.toISOString(),
						}),
					],
				};
			}

			const collection = doc.collectionId
				? await findCollection(db, doc.collectionId, auth.teamId)
				: null;
			const bodyLength = (doc.text ?? '').length;

			if (confirm !== true) {
				return {
					content: [
						jsonText({
							status: 'confirm_required',
							message:
								'Preview only — call delete_document again with confirm=true to actually delete. The document will be moved to trash (soft delete) and can be restored in the app.',
							preview: {
								id: doc.id,
								title: doc.title,
								emoji: doc.emoji,
								collectionId: doc.collectionId,
								collectionName: collection?.name ?? null,
								bodyLength,
								updatedAt: doc.updatedAt.toISOString(),
							},
						}),
					],
				};
			}

			const deleted = await deleteDocument(db, actor, id);
			if (!deleted) {
				return {
					content: [
						{
							type: 'text' as const,
							text: 'Delete failed — document may have been modified concurrently',
						},
					],
					isError: true,
				};
			}

			await logMcpMutation({
				db,
				auth,
				tool: 'delete_document',
				action: 'document.delete',
				resourceId: deleted.id,
				metadata: { collectionId: doc.collectionId },
			});

			return {
				content: [
					jsonText({
						status: 'deleted',
						id: deleted.id,
						deletedAt: new Date().toISOString(),
					}),
				],
			};
		}
	);

	server.registerTool(
		'append_to_document',
		{
			title: 'Append to Document',
			description:
				'Appends Markdown content to the end of an existing document. Preserves existing content. Use this for incremental updates instead of replacing the whole body via update_document. A blank line is inserted before the new content to keep block separation intact.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to append to'),
				markdown: z
					.string()
					.min(1)
					.describe(
						'Markdown fragment to append. Will be separated from existing content by a blank line.'
					),
			}),
		},
		async ({ id, markdown }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(id);
			if (loaded.error) {
				return { content: [loaded.error], isError: true };
			}
			const outcome = await bodyService.append(actor, id, markdown);
			const err = bodyErrorEnvelope(outcome);
			if (err) return err;
			emitDocumentContentUpdated(db, auth.teamId, auth.userId, id);
			await dispatchDocumentUpdatedForActor(db, actor, id, true);
			const updated = await findDocument(db, id, auth.teamId);

			await logMcpMutation({
				db,
				auth,
				tool: 'append_to_document',
				action: 'document.append',
				resourceId: id,
				metadata: { fragmentLength: markdown.length },
			});

			return {
				content: [
					jsonText({
						status: 'appended',
						id,
						revision: updated?.revision,
						updatedAt: updated?.updatedAt.toISOString(),
					}),
				],
			};
		}
	);

	server.registerTool(
		'prepend_to_document',
		{
			title: 'Prepend to Document',
			description:
				'Prepends Markdown content to the beginning of an existing document. Preserves existing content. A blank line is inserted after the new content.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to prepend to'),
				markdown: z
					.string()
					.min(1)
					.describe(
						'Markdown fragment to prepend. Will be separated from existing content by a blank line.'
					),
			}),
		},
		async ({ id, markdown }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(id);
			if (loaded.error) {
				return { content: [loaded.error], isError: true };
			}
			const outcome = await bodyService.prepend(actor, id, markdown);
			const err = bodyErrorEnvelope(outcome);
			if (err) return err;
			emitDocumentContentUpdated(db, auth.teamId, auth.userId, id);
			await dispatchDocumentUpdatedForActor(db, actor, id, true);
			const updated = await findDocument(db, id, auth.teamId);

			await logMcpMutation({
				db,
				auth,
				tool: 'prepend_to_document',
				action: 'document.prepend',
				resourceId: id,
				metadata: { fragmentLength: markdown.length },
			});

			return {
				content: [
					jsonText({
						status: 'prepended',
						id,
						revision: updated?.revision,
						updatedAt: updated?.updatedAt.toISOString(),
					}),
				],
			};
		}
	);

	server.registerTool(
		'insert_after_heading',
		{
			title: 'Insert After Heading',
			description:
				'Inserts a Markdown fragment directly after a heading identified by its exact text. Matches the first heading whose text equals heading (case-insensitive, whitespace-trimmed) at any level (H1–H6). Fails with HEADING_NOT_FOUND when no such heading exists — callers may then fall back to append_to_document.',
			inputSchema: z.object({
				id: z.string().uuid().describe('Document ID to modify'),
				heading: z
					.string()
					.min(1)
					.describe(
						'Exact heading text (case-insensitive, whitespace-trimmed) to insert after.'
					),
				markdown: z
					.string()
					.min(1)
					.describe(
						'Markdown fragment to insert immediately after the matched heading, separated by a blank line.'
					),
			}),
		},
		async ({ id, heading, markdown }) => {
			requireScope('write');
			const loaded = await loadWritableDocument(id);
			if (loaded.error) {
				return { content: [loaded.error], isError: true };
			}
			const outcome = await bodyService.insertAfterHeading(actor, id, heading, markdown);
			const err = bodyErrorEnvelope(outcome);
			if (err) return err;
			emitDocumentContentUpdated(db, auth.teamId, auth.userId, id);
			await dispatchDocumentUpdatedForActor(db, actor, id, true);
			const updated = await findDocument(db, id, auth.teamId);

			await logMcpMutation({
				db,
				auth,
				tool: 'insert_after_heading',
				action: 'document.insert_after_heading',
				resourceId: id,
				metadata: { heading, fragmentLength: markdown.length },
			});

			return {
				content: [
					jsonText({
						status: 'inserted',
						id,
						revision: updated?.revision,
						updatedAt: updated?.updatedAt.toISOString(),
					}),
				],
			};
		}
	);

	// ── Brain Tools (Karpathy-style memory shortcuts) ─────────────
	// Thin wrappers around src/lib/server/mcp/brain-tools.ts so the bulk
	// of the logic stays unit-testable in isolation. See docs/karpathy-brain.

	const brainCtx = { db, auth, actor, getAccessMap, bodyService };

	function brainResultToContent(result: Awaited<ReturnType<typeof brainQuickCapture>>): {
		content: { type: 'text'; text: string }[];
		isError?: boolean;
	} {
		if (result.ok) {
			return { content: [jsonText(result.payload)] };
		}
		return {
			content: [jsonText({ status: 'error', code: result.code, message: result.message })],
			isError: true,
		};
	}

	server.registerTool(
		'quick_capture',
		{
			title: 'Quick Capture',
			description:
				'Drops a thought into the team\'s configured Inbox collection in ONE call. Default mode "append" finds (or creates) a single doc named "Inbox" and appends a timestamped entry; mode "new" creates a fresh document per call. Requires an inbox collection configured in Settings → Developers → MCP. Returns INBOX_NOT_CONFIGURED otherwise.',
			inputSchema: z.object({
				content: z
					.string()
					.min(1)
					.max(20000)
					.describe('Markdown content to capture. Becomes a new line in the Inbox doc.'),
				mode: z
					.enum(['append', 'new'])
					.optional()
					.describe(
						'append (default) → add to a single rolling "Inbox" doc; new → create a separate doc per capture.'
					),
				title: z
					.string()
					.max(200)
					.optional()
					.describe(
						'Only used when mode="new". When omitted, a title is derived from the first line of content.'
					),
			}),
		},
		async ({ content, mode, title }) => {
			const result = await brainQuickCapture(brainCtx, { content, mode, title });
			if (result.ok) {
				await logMcpMutation({
					db,
					auth,
					tool: 'quick_capture',
					action: 'brain.quick_capture',
					resourceId:
						typeof result.payload.id === 'string' ? result.payload.id : undefined,
					metadata: {
						mode: result.payload.mode ?? 'append',
						status: result.payload.status,
						contentLength: content.length,
					},
				});
			}
			return brainResultToContent(result);
		}
	);

	server.registerTool(
		'journal_append',
		{
			title: 'Journal Append',
			description:
				'Appends a markdown entry to today\'s journal document in the team\'s configured Journal collection. Auto-creates the doc on first call of the day (title "Journal YYYY-MM-DD", UTC). Falls back to the Inbox collection when no Journal collection is configured.',
			inputSchema: z.object({
				content: z
					.string()
					.min(1)
					.max(20000)
					.describe('Markdown content to append. Inserted as a new section.'),
				date: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.optional()
					.describe(
						'Override target date (UTC, format YYYY-MM-DD). Defaults to today. Useful for backfilling.'
					),
				heading: z
					.string()
					.max(200)
					.optional()
					.describe(
						'Optional H3 heading prefixed before the content (e.g. "Coffee chat with Lena").'
					),
			}),
		},
		async ({ content, date, heading }) => {
			const result = await brainJournalAppend(brainCtx, { content, date, heading });
			if (result.ok) {
				await logMcpMutation({
					db,
					auth,
					tool: 'journal_append',
					action: 'brain.journal_append',
					resourceId:
						typeof result.payload.id === 'string' ? result.payload.id : undefined,
					metadata: {
						status: result.payload.status,
						date: date ?? null,
						hasHeading: heading !== undefined,
						contentLength: content.length,
					},
				});
			}
			return brainResultToContent(result);
		}
	);

	server.registerTool(
		'recent_activity',
		{
			title: 'Recent Activity',
			description:
				'Lists documents updated within the last N days, newest first. Optimized for "what was I working on lately?" prompts — returns id, title, collection, last-modifier, updatedAt only (no body). Filterable by collection.',
			inputSchema: z.object({
				days: z
					.number()
					.int()
					.min(1)
					.max(365)
					.optional()
					.describe('Lookback window in days (default 7).'),
				collectionId: z
					.string()
					.uuid()
					.optional()
					.describe('Restrict to a single collection.'),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe('Max number of documents (default 30).'),
			}),
		},
		async ({ days, collectionId, limit }) => {
			const result = await brainRecentActivity(brainCtx, { days, collectionId, limit });
			return brainResultToContent(result);
		}
	);

	// ── Resources ──────────────────────────────────────────────────

	const documentTemplate = new ResourceTemplate('orimora://documents/{id}', {
		list: async () => {
			requireScope('read');
			const am = await getAccessMap();
			// A3-H-14: both layers — owner ACL (access) AND key scope (filter).
			let docs = await listDocuments(db, auth.teamId, {
				limit: 100,
				recent: true,
				access: actor,
			});
			docs = filterDocuments(am, docs);
			return {
				resources: docs.map((d) => ({
					uri: `orimora://documents/${d.id}`,
					name: d.emoji ? `${d.emoji} ${d.title}` : d.title,
					mimeType: 'text/plain' as const,
				})),
			};
		},
	});

	server.resource(
		'document',
		documentTemplate,
		{
			description: 'A single document with full content as Markdown-like plain text',
			mimeType: 'text/plain',
		},
		async (uri, variables) => {
			requireScope('read');
			const am = await getAccessMap();
			const id = String(variables.id);
			const doc = await findDocument(db, id, auth.teamId);
			if (!doc) {
				return {
					contents: [
						{ uri: uri.href, text: 'Document not found', mimeType: 'text/plain' },
					],
				};
			}
			if (
				!canRead(resolveDocumentAccess(am, doc.id, doc.collectionId)) ||
				!(await canReadDocument(db, actor, doc))
			) {
				return {
					contents: [
						{ uri: uri.href, text: 'Document not found', mimeType: 'text/plain' },
					],
				};
			}
			const collection = doc.collectionId
				? await findCollection(db, doc.collectionId, auth.teamId)
				: null;
			const header = [
				doc.emoji ? `${doc.emoji} ${doc.title}` : doc.title,
				`Collection: ${collection?.name ?? 'none'}`,
				`Updated: ${doc.updatedAt.toISOString()}`,
				'---',
			].join('\n');
			return {
				contents: [
					{
						uri: uri.href,
						text: `${header}\n${doc.text ?? '(empty document)'}`,
						mimeType: 'text/plain',
					},
				],
			};
		}
	);

	const collectionTemplate = new ResourceTemplate('orimora://collections/{id}', {
		list: async () => {
			requireScope('read');
			const am = await getAccessMap();
			let cols = await listCollections(db, auth.teamId);
			cols = filterCollections(am, cols);
			return {
				resources: cols.map((c) => ({
					uri: `orimora://collections/${c.id}`,
					name: c.name,
					mimeType: 'application/json' as const,
				})),
			};
		},
	});

	server.resource(
		'collection',
		collectionTemplate,
		{
			description: 'Collection metadata and its document list',
			mimeType: 'application/json',
		},
		async (uri, variables) => {
			requireScope('read');
			const am = await getAccessMap();
			const id = String(variables.id);
			// A3-H-14: both layers — key scope AND the owner's restricted-collection ACL.
			if (
				!canRead(resolveCollectionAccess(am, id)) ||
				!(await canAccessCollection(db, actor, id))
			) {
				return {
					contents: [
						{
							uri: uri.href,
							text: '{"error":"Collection not found"}',
							mimeType: 'application/json',
						},
					],
				};
			}
			const col = await findCollection(db, id, auth.teamId);
			if (!col) {
				return {
					contents: [
						{
							uri: uri.href,
							text: '{"error":"Collection not found"}',
							mimeType: 'application/json',
						},
					],
				};
			}
			let docs = await listDocuments(db, auth.teamId, {
				collectionId: id,
				limit: 200,
				access: actor,
			});
			docs = filterDocuments(am, docs);
			return {
				contents: [
					{
						uri: uri.href,
						text: JSON.stringify(
							{
								id: col.id,
								name: col.name,
								description: col.description,
								documents: docs.map((d) => ({
									id: d.id,
									title: d.title,
									emoji: d.emoji,
								})),
							},
							null,
							2
						),
						mimeType: 'application/json',
					},
				],
			};
		}
	);

	return { server, auth, accessMap };
}
