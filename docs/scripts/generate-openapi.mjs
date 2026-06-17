/**
 * Generates public/openapi.json for the Starlight API docs.
 *
 * Run: node scripts/generate-openapi.mjs
 *
 * Uses @asteasolutions/zod-to-openapi to define schemas programmatically.
 * The schemas mirror the Zod definitions in the main app's API routes –
 * they are kept in sync manually (or via future automation, see PROJECT_PLAN Stufe 2).
 */

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	OpenAPIRegistry,
	OpenApiGeneratorV31,
	extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(__dirname, '../public/openapi.json');

/** Root package.json in monorepo dev/CI; docs/package.json when Coolify builds from /docs only. */
const versionPkgCandidates = [
	resolve(__dirname, '../../package.json'),
	resolve(__dirname, '../package.json'),
];
const versionPkgPath = versionPkgCandidates.find((p) => existsSync(p));
if (!versionPkgPath) {
	throw new Error(
		'No package.json found for OpenAPI version (expected repo root or docs/package.json)'
	);
}
const { version } = JSON.parse(readFileSync(versionPkgPath, 'utf-8'));

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------
const registry = new OpenAPIRegistry();

// ---------------------------------------------------------------------------
// Security schemes
// ---------------------------------------------------------------------------
const bearerAuth = registry.registerComponent('securitySchemes', 'BearerAuth', {
	type: 'http',
	scheme: 'bearer',
	description: 'API key issued from Settings → Developers. Prefix: `kb_`',
});

const channelBearerAuth = registry.registerComponent('securitySchemes', 'ChannelBearerAuth', {
	type: 'http',
	scheme: 'bearer',
	description:
		'Publishing channel token. Create via Settings → Publishing → Channels → Tokens. ' +
		'Scoped to a single channel; not interchangeable with user API keys.',
});

// ---------------------------------------------------------------------------
// Shared schemas
// ---------------------------------------------------------------------------
const ErrorSchema = registry.register(
	'Error',
	z.object({
		error: z.string().describe('Human-readable error message'),
	})
);

const PaginationMeta = z.object({
	total: z.number().int().describe('Total number of matching records'),
	limit: z.number().int().describe('Page size'),
	offset: z.number().int().describe('Page offset'),
});

// ---------------------------------------------------------------------------
// Document schemas
// ---------------------------------------------------------------------------
const DocumentSchema = registry.register(
	'Document',
	z.object({
		id: z.string().uuid(),
		title: z.string().describe('Document title'),
		emoji: z.string().nullable().describe('Optional emoji prefix for the document icon'),
		text: z.string().nullable().describe('Plain-text content (read-only, derived from body)'),
		collectionId: z.string().uuid().nullable(),
		parentDocumentId: z.string().uuid().nullable(),
		teamId: z.string().uuid(),
		createdById: z.string().uuid().nullable(),
		lastModifiedById: z.string().uuid().nullable(),
		publishedAt: z.string().datetime().nullable().describe('null = draft'),
		archivedAt: z.string().datetime().nullable(),
		deletedAt: z.string().datetime().nullable(),
		revision: z.number().int(),
		tags: z
			.array(z.string())
			.describe("The document's unrestricted tag names (restricted/ACL tags are excluded)"),
		sortOrder: z.number(),
		fullWidth: z.boolean(),
		collaborativeId: z.string().nullable(),
		createdAt: z.string().datetime(),
		updatedAt: z.string().datetime(),
	})
);

const CreateDocumentBody = registry.register(
	'CreateDocumentBody',
	z.object({
		title: z.string().max(255).optional().describe('Default: "Untitled"'),
		collectionId: z.string().uuid(),
		parentDocumentId: z.string().uuid().optional(),
		text: z.string().optional().describe('Markdown body — converted to TipTap JSON internally'),
		content: z
			.unknown()
			.optional()
			.describe(
				'TipTap / ProseMirror JSON document. Use instead of `text` when you already have structured JSON.'
			),
		publish: z.boolean().optional().describe('Publish immediately when true'),
		tags: z
			.array(z.string())
			.optional()
			.describe(
				'Flat tag names to set (create-or-reuse by normalized name). Replaces the document’s unrestricted tags; omit to leave tags untouched. Restricted tags are never set via the API.'
			),
	})
);

const UpdateDocumentBody = registry.register(
	'UpdateDocumentBody',
	z.object({
		title: z.string().max(255).optional(),
		text: z.string().optional().describe('Markdown body — replaces editor content when set'),
		content: z
			.unknown()
			.optional()
			.describe('TipTap JSON — takes precedence over `text` when both are sent'),
		published: z.boolean().optional().describe('true = publish, false = unpublish / draft'),
		tags: z
			.array(z.string())
			.optional()
			.describe(
				'Flat tag names to set (create-or-reuse). Replaces the document’s unrestricted tags; omit to leave tags untouched.'
			),
	})
);

// ---------------------------------------------------------------------------
// Collection schemas
// ---------------------------------------------------------------------------
const CollectionSchema = registry.register(
	'Collection',
	z.object({
		id: z.string().uuid(),
		name: z.string(),
		icon: z.string().nullable(),
		color: z.string().nullable(),
		description: z.string().nullable(),
		teamId: z.string().uuid(),
		createdById: z.string().uuid().nullable(),
		archivedAt: z.string().datetime().nullable(),
		sortOrder: z.number(),
		createdAt: z.string().datetime(),
		updatedAt: z.string().datetime(),
	})
);

const CreateCollectionBody = registry.register(
	'CreateCollectionBody',
	z.object({
		name: z.string().min(1).max(255),
		icon: z.string().optional(),
		color: z.string().optional(),
		description: z.string().optional(),
	})
);

// ---------------------------------------------------------------------------
// Me schema
// ---------------------------------------------------------------------------
const MeResponse = registry.register(
	'MeResponse',
	z.object({
		id: z.string().uuid(),
		name: z.string(),
		email: z.string().email(),
		teamId: z.string().uuid(),
		role: z
			.enum(['admin', 'member', 'viewer'])
			.describe(
				'DEPRECATED — computed from capabilities via computeLegacyRole(). ' +
					'Use `capabilities` instead. Removed in v0.2.0. ' +
					'Mapping: settings.team_edit or system-admin → admin; ' +
					'document.create → member; otherwise viewer.'
			)
			.openapi({ deprecated: true }),
		capabilities: z
			.array(z.string())
			.describe(
				'Granted capabilities for this user/team. System admins receive ["*"]. ' +
					'Use these to gate integration behaviour instead of `role`.'
			),
	})
);

// ---------------------------------------------------------------------------
// Routes: /api/v1/me
// ---------------------------------------------------------------------------
registry.registerPath({
	method: 'get',
	path: '/api/v1/me',
	operationId: 'getMe',
	summary: 'Get authenticated user info',
	description:
		'Returns identity and permission data for the caller. ' +
		'Used by integrations (n8n, MCP clients, custom bots) to validate credentials ' +
		'and discover what the caller is allowed to do.\n\n' +
		'The `role` field is **deprecated** (ADR 0004). New integrations MUST gate on ' +
		'`capabilities` instead. The field will be removed in v0.2.0; the endpoint itself remains.\n\n' +
		'Sunset is signalled via response headers:\n' +
		'- `Sunset: Sun, 15 Nov 2026 00:00:00 GMT` (RFC 8594)\n' +
		'- `Link: <ADR URL>; rel="deprecation"; type="text/html"` (RFC 8288)',
	tags: ['Auth'],
	security: [{ BearerAuth: [] }],
	responses: {
		200: {
			description: 'Authenticated user info',
			content: {
				'application/json': {
					schema: z.object({ data: MeResponse }),
				},
			},
			headers: {
				Sunset: {
					description:
						'RFC 8594 — planned removal date of the `role` field (IMF-fixdate)',
					schema: { type: 'string', example: 'Sun, 15 Nov 2026 00:00:00 GMT' },
				},
				Link: {
					description: 'RFC 8288 — link to the ADR describing the capabilities migration',
					schema: {
						type: 'string',
						example:
							'<https://docs.orimora.com/guides/api-overview/>; rel="deprecation"; type="text/html"',
					},
				},
			},
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Routes: /api/v1/documents
// ---------------------------------------------------------------------------
registry.registerPath({
	method: 'get',
	path: '/api/v1/documents',
	operationId: 'listDocuments',
	summary: 'List documents',
	description:
		'Returns a paginated list of documents. Use `updatedSince` for incremental sync (e.g. Obsidian plugin).',
	tags: ['Documents'],
	security: [{ BearerAuth: [] }],
	request: {
		query: z.object({
			collectionId: z.string().uuid().optional().describe('Filter by collection'),
			parentDocumentId: z
				.string()
				.uuid()
				.optional()
				.describe('Filter to direct children of this document'),
			title: z
				.string()
				.max(255)
				.optional()
				.describe(
					'Exact title match, case-insensitive — for targeted existence lookups (used by the Obsidian plugin)'
				),
			status: z.enum(['published', 'draft']).optional().describe('Filter by publish status'),
			tag: z
				.string()
				.max(100)
				.optional()
				.describe('Filter to documents carrying this tag (by name, case-insensitive)'),
			deleted: z
				.enum(['true', 'false'])
				.optional()
				.describe(
					'When `true`, lists the trash (soft-deleted documents) instead of active ones'
				),
			limit: z.coerce.number().int().min(1).max(100).default(25).optional(),
			offset: z.coerce.number().int().min(0).default(0).optional(),
			updatedSince: z
				.string()
				.datetime()
				.optional()
				.describe(
					'ISO 8601 datetime. When set, returns only documents updated after this timestamp. Raises the default limit to 500.'
				),
			format: z
				.enum(['markdown'])
				.optional()
				.describe(
					'When `markdown` and `updatedSince` is set, includes a `markdownText` field per document'
				),
		}),
	},
	responses: {
		200: {
			description: 'Paginated list of documents',
			content: {
				'application/json': {
					schema: z.union([
						PaginationMeta.extend({ data: z.array(DocumentSchema) }),
						z.object({
							data: z.array(
								DocumentSchema.extend({ markdownText: z.string().optional() })
							),
							updatedSince: z.string().datetime(),
						}),
					]),
				},
			},
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

registry.registerPath({
	method: 'post',
	path: '/api/v1/documents',
	operationId: 'createDocument',
	summary: 'Create a document',
	tags: ['Documents'],
	security: [{ BearerAuth: [] }],
	request: {
		body: { content: { 'application/json': { schema: CreateDocumentBody } }, required: true },
	},
	responses: {
		201: {
			description: 'Created document',
			content: { 'application/json': { schema: z.object({ data: DocumentSchema }) } },
		},
		400: {
			description: 'Validation error',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

registry.registerPath({
	method: 'get',
	path: '/api/v1/documents/{id}',
	operationId: 'getDocument',
	summary: 'Get a document',
	tags: ['Documents'],
	security: [{ BearerAuth: [] }],
	request: { params: z.object({ id: z.string().uuid() }) },
	responses: {
		200: {
			description: 'Document',
			content: { 'application/json': { schema: z.object({ data: DocumentSchema }) } },
		},
		404: { description: 'Not found', content: { 'application/json': { schema: ErrorSchema } } },
	},
});

registry.registerPath({
	method: 'patch',
	path: '/api/v1/documents/{id}',
	operationId: 'updateDocument',
	summary: 'Update a document',
	tags: ['Documents'],
	security: [{ BearerAuth: [] }],
	request: {
		params: z.object({ id: z.string().uuid() }),
		body: { content: { 'application/json': { schema: UpdateDocumentBody } }, required: true },
	},
	responses: {
		200: {
			description: 'Updated document',
			content: { 'application/json': { schema: z.object({ data: DocumentSchema }) } },
		},
		400: {
			description: 'Validation error',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		404: { description: 'Not found', content: { 'application/json': { schema: ErrorSchema } } },
	},
});

registry.registerPath({
	method: 'delete',
	path: '/api/v1/documents/{id}',
	operationId: 'deleteDocument',
	summary: 'Delete a document (soft delete)',
	description: 'Moves the document to trash. Hard-delete is not exposed via the API.',
	tags: ['Documents'],
	security: [{ BearerAuth: [] }],
	request: { params: z.object({ id: z.string().uuid() }) },
	responses: {
		200: {
			description: 'Deleted document ID',
			content: { 'application/json': { schema: z.object({ id: z.string().uuid() }) } },
		},
		404: { description: 'Not found', content: { 'application/json': { schema: ErrorSchema } } },
	},
});

registry.registerPath({
	method: 'post',
	path: '/api/v1/documents/{id}/restore',
	operationId: 'restoreDocument',
	summary: 'Restore a document from trash',
	description:
		'Inverse of delete — restores a soft-deleted document to its collection. No-op-safe. List the trash via `GET /api/v1/documents?deleted=true`.',
	tags: ['Documents'],
	security: [{ BearerAuth: [] }],
	request: { params: z.object({ id: z.string().uuid() }) },
	responses: {
		200: {
			description: 'Restored document',
			content: {
				'application/json': {
					schema: z.object({
						data: z.object({ id: z.string().uuid(), status: z.literal('restored') }),
					}),
				},
			},
		},
		404: {
			description: 'Not found or not in trash',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Routes: /api/v1/tags
// ---------------------------------------------------------------------------
const TagSchema = registry.register(
	'Tag',
	z.object({
		id: z.string().uuid(),
		name: z.string().describe('Normalized (lowercased) tag name'),
		color: z.string().nullable().describe('Optional UI color `#rrggbb`'),
		documentCount: z
			.number()
			.int()
			.optional()
			.describe('Number of documents carrying this tag'),
	})
);

registry.registerPath({
	method: 'get',
	path: '/api/v1/tags',
	operationId: 'listTags',
	summary: 'List tags',
	description:
		'Lists tags visible to the caller. Restricted tags the caller has no ACL for are excluded.',
	tags: ['Tags'],
	security: [{ BearerAuth: [] }],
	responses: {
		200: {
			description: 'List of visible tags',
			content: { 'application/json': { schema: z.object({ data: z.array(TagSchema) }) } },
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

registry.registerPath({
	method: 'post',
	path: '/api/v1/tags',
	operationId: 'createTag',
	summary: 'Create a tag',
	description: 'Creates a tag (or reuses an existing one with the same normalized name).',
	tags: ['Tags'],
	security: [{ BearerAuth: [] }],
	request: {
		body: {
			content: {
				'application/json': {
					schema: z.object({
						name: z.string().min(1).max(100),
						color: z.string().max(32).nullish().describe('Optional UI color `#rrggbb`'),
					}),
				},
			},
			required: true,
		},
	},
	responses: {
		201: {
			description: 'Created (or reused) tag',
			content: { 'application/json': { schema: z.object({ data: TagSchema }) } },
		},
		400: {
			description: 'Validation error',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Routes: /api/v1/collections
// ---------------------------------------------------------------------------
registry.registerPath({
	method: 'get',
	path: '/api/v1/collections',
	operationId: 'listCollections',
	summary: 'List collections',
	tags: ['Collections'],
	security: [{ BearerAuth: [] }],
	responses: {
		200: {
			description: 'List of collections',
			content: {
				'application/json': { schema: z.object({ data: z.array(CollectionSchema) }) },
			},
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

registry.registerPath({
	method: 'post',
	path: '/api/v1/collections',
	operationId: 'createCollection',
	summary: 'Create a collection',
	tags: ['Collections'],
	security: [{ BearerAuth: [] }],
	request: {
		body: { content: { 'application/json': { schema: CreateCollectionBody } }, required: true },
	},
	responses: {
		201: {
			description: 'Created collection',
			content: { 'application/json': { schema: z.object({ data: CollectionSchema }) } },
		},
		400: {
			description: 'Validation error',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// Note: GET/PATCH/DELETE /api/v1/collections/{id} are not yet implemented.
// Collection mutations are available via internal RPC routes (/api/collections.*).
// These paths will be added here once the RESTful v1 endpoints exist.

// ---------------------------------------------------------------------------
// Routes: /api/v1/collections.export
// ---------------------------------------------------------------------------
registry.registerPath({
	method: 'get',
	path: '/api/v1/collections.export',
	operationId: 'exportCollection',
	summary: 'Export collection as ZIP',
	description:
		'Downloads all documents in a collection as a ZIP archive.\n\n' +
		'**Authorization:** Three-layer check:\n' +
		'1. API key must carry the `read` scope.\n' +
		"2. If the key uses restricted mode, the collection must be in the key's allowlist.\n" +
		'3. The caller must have read access to the collection (same as document listing).\n\n' +
		'`format=zip` (default) returns Markdown files. `format=html` returns HTML files.',
	tags: ['Collections'],
	security: [{ BearerAuth: [] }],
	request: {
		query: z.object({
			id: z.string().uuid().describe('Collection ID to export'),
			format: z.enum(['zip', 'html']).default('zip').optional(),
		}),
	},
	responses: {
		200: {
			description: 'ZIP archive download',
			content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		403: {
			description: 'Forbidden (missing read scope or insufficient permissions)',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		404: {
			description: 'Collection not found',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Publishing schemas
// ---------------------------------------------------------------------------
const PublishedDocumentSchema = registry.register(
	'PublishedDocument',
	z.object({
		id: z.string().uuid(),
		title: z.string(),
		emoji: z.string().nullable(),
		text: z.string().nullable().describe('Plain-text content'),
		collectionId: z.string().uuid().nullable(),
		publishedAt: z.string().datetime(),
		updatedAt: z.string().datetime(),
		markdownText: z
			.string()
			.optional()
			.describe('Markdown body — only present when requested via channel format settings'),
	})
);

// ---------------------------------------------------------------------------
// Routes: /api/v1/published/{channelId}/documents
// ---------------------------------------------------------------------------
registry.registerPath({
	method: 'get',
	path: '/api/v1/published/{channelId}/documents',
	operationId: 'listPublishedDocuments',
	summary: 'List published documents in a channel',
	description:
		'Returns published documents accessible via a publishing channel. ' +
		'Authentication uses a **channel token** (not a user API key) — ' +
		'create one in Settings → Publishing → Channels → Tokens.\n\n' +
		'Supports cursor-based pagination via `cursor` (ISO timestamp of the last seen `updatedAt`). ' +
		'Use `updatedSince` for incremental sync.',
	tags: ['Publishing'],
	security: [{ ChannelBearerAuth: [] }],
	request: {
		params: z.object({ channelId: z.string().uuid() }),
		query: z.object({
			limit: z.coerce.number().int().min(1).max(200).default(50).optional(),
			cursor: z
				.string()
				.optional()
				.describe(
					'ISO timestamp — returns documents updated before this point (pagination)'
				),
			updatedSince: z
				.string()
				.datetime({ offset: true })
				.optional()
				.describe('ISO 8601 — return only documents updated after this timestamp'),
		}),
	},
	responses: {
		200: {
			description: 'Paginated list of published documents',
			content: {
				'application/json': {
					schema: z.object({
						data: z.array(PublishedDocumentSchema),
						nextCursor: z
							.string()
							.optional()
							.describe('Pass as `cursor` in the next request to get the next page'),
					}),
				},
			},
		},
		401: {
			description: 'Unauthorized (missing or invalid channel token)',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		403: {
			description: 'Token does not match the requested channel',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Routes: /api/v1/collections/{id} (F-17-002)
// ---------------------------------------------------------------------------
// Single-collection lookup. Closes the n8n `collection.get` O(n) workaround
// (list-and-filter, broken under pagination). Same auth + restricted-mode
// 404-collapse semantics as `GET /api/v1/collections`.
registry.registerPath({
	method: 'get',
	path: '/api/v1/collections/{id}',
	operationId: 'getCollectionV1',
	summary: 'Fetch a single collection by ID',
	description:
		'Returns one collection scoped to the caller’s team. ' +
		'Restricted-mode API keys without read access receive **404** ' +
		'(existence is intentionally never confirmed).',
	tags: ['Collections'],
	security: [{ BearerAuth: [] }],
	request: {
		params: z.object({
			id: z.string().uuid().describe('Collection UUID'),
		}),
	},
	responses: {
		200: {
			description: 'The collection',
			content: { 'application/json': { schema: z.object({ data: CollectionSchema }) } },
		},
		401: {
			description: 'Missing / invalid API key',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		403: {
			description: 'API key lacks the `read` scope',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		404: {
			description: 'Collection not found, or restricted-mode key has no access',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Routes: /api/v1/webhooks (F-16-005)
// ---------------------------------------------------------------------------
// Used by n8n's webhookMethods.checkExists (Orimora.node.ts) to verify whether
// a webhook subscription is still registered. API-key auth requires the `read`
// scope. The route is intentionally read-only — webhook CRUD lives behind
// session-cookie auth at /api/webhooks.* (separate spec section above).
const WebhookSchema = registry.register(
	'Webhook',
	z.object({
		id: z.string().uuid(),
		teamId: z.string().uuid(),
		url: z.string().url(),
		events: z
			.array(z.string())
			.describe(
				'Event names this webhook subscribes to. Examples: document.created, ' +
					'collection.updated. See the Webhooks tag for the full list.'
			),
		enabled: z.boolean(),
		createdAt: z.string().datetime(),
		lastDeliveryAt: z.string().datetime().nullable(),
	})
);

registry.registerPath({
	method: 'get',
	path: '/api/v1/webhooks',
	operationId: 'listWebhooksV1',
	summary: 'List webhook subscriptions for the authenticated team',
	description:
		'Returns all webhook subscriptions belonging to the API key’s team. ' +
		'Intended for integration tooling (n8n `webhookMethods.checkExists`) ' +
		'to verify a subscription still exists. ' +
		'For CRUD operations use the session-only `/api/webhooks.*` endpoints.',
	tags: ['Webhooks'],
	security: [{ BearerAuth: [] }],
	responses: {
		200: {
			description: 'Webhook list (no pagination — typically < 20 per team)',
			content: {
				'application/json': {
					schema: z.object({ data: z.array(WebhookSchema) }),
				},
			},
		},
		401: {
			description: 'Missing / invalid API key',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		403: {
			description: 'API key lacks the `read` scope',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

registry.registerPath({
	method: 'get',
	path: '/api/v1/published/{channelId}/documents/{id}',
	operationId: 'getPublishedDocument',
	summary: 'Get a single published document',
	description:
		'Fetches one published document by its UUID. ' +
		'Authentication uses the same **channel token** as the list endpoint.',
	tags: ['Publishing'],
	security: [{ ChannelBearerAuth: [] }],
	request: {
		params: z.object({
			channelId: z.string().uuid(),
			id: z.string().uuid().describe('Document UUID'),
		}),
	},
	responses: {
		200: {
			description: 'Published document',
			content: {
				'application/json': { schema: z.object({ data: PublishedDocumentSchema }) },
			},
		},
		401: {
			description: 'Unauthorized',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		403: {
			description: 'Token does not match the channel or document not in channel scope',
			content: { 'application/json': { schema: ErrorSchema } },
		},
		404: {
			description: 'Document not found or not published',
			content: { 'application/json': { schema: ErrorSchema } },
		},
	},
});

// ---------------------------------------------------------------------------
// Generate
// ---------------------------------------------------------------------------
const generator = new OpenApiGeneratorV31(registry.definitions);

const spec = generator.generateDocument({
	openapi: '3.1.0',
	info: {
		title: 'Orimora REST API',
		version,
		description: `
Programmatic access to documents and collections on your Orimora workspace.

**Human-readable guide:** see the docs site *REST API overview* (authentication, scopes, pagination, incremental sync).

## Authentication

Create an API key under **Settings → Developers** (prefix \`kb_\`). Send it as a Bearer token on every request:

\`\`\`http
Authorization: Bearer kb_your_api_key_here
\`\`\`

Keys carry scopes such as \`read\`, \`write\`, and \`admin\`. Narrow scopes for integrations.

## Base URL

Use your deployment origin (same host as the web app), for example:

\`\`\`
https://wiki.example.com
\`\`\`

## Rate limiting (typical deployment)

- **All \`/api/*\` routes:** about **100 requests per minute** per authenticated user or client IP (sliding window; \`429\` when exceeded).
- **Health check** \`GET /api/health\` is not subject to this global limit.

Responses may include \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\`, and on throttle \`Retry-After\` with JSON \`{ "error", "retryAfterSeconds" }\`.

## Pagination and incremental sync

- Standard list: use \`limit\` (max 100, default 25) and \`offset\`; response includes \`total\`.
- **Incremental sync:** pass \`updatedSince\` (ISO 8601). Response shape omits classic total pagination; optionally add \`format=markdown\` for a \`markdownText\` field per row.

## Errors

JSON error bodies generally look like \`{ "error": "message" }\` with HTTP 4xx/5xx.
    `.trim(),
		contact: {
			name: 'Orimora',
			url: 'https://github.com/orimora-app/orimora',
		},
		license: { name: 'MIT' },
	},
	servers: [
		{ url: 'https://your-orimora-instance.example.com', description: 'Production (HTTPS)' },
		{
			url: 'http://localhost:3000',
			description: 'Docker Compose (app published on port 3000)',
		},
		{ url: 'http://localhost:5173', description: 'Local Vite dev server' },
	],
	tags: [
		{ name: 'Auth', description: 'Identity and capability info for the authenticated caller' },
		{ name: 'Documents', description: 'Create and manage wiki documents' },
		{
			name: 'Collections',
			description: 'Organize documents into collections. Export requires `read` scope.',
		},
		{
			name: 'Publishing',
			description:
				'Pull published documents via channel tokens. ' +
				'Authenticate with a **channel token** (ChannelBearerAuth), not a user API key.',
		},
	],
});

mkdirSync(resolve(__dirname, '../public'), { recursive: true });
writeFileSync(OUT, JSON.stringify(spec, null, 2), 'utf-8');
console.log(`✓ OpenAPI spec written to ${OUT}`);
