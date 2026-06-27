/**
 * "Karpathy brain" convenience operations for the MCP layer.
 *
 * These functions are pure server-side helpers — no MCP SDK dependency —
 * so they can be unit-tested in isolation. The MCP server wraps them with
 * `registerTool` in `server.ts` and only forwards already-validated input.
 *
 * Design goals:
 *   - One round-trip per common brain action (capture, journal entry,
 *     "what was I working on?"), so the LLM saves tokens vs. multi-step
 *     list/find/create chains.
 *   - Hard-fail with structured error codes when prerequisites are missing
 *     (no inbox/journal collection configured, no write access). The LLM
 *     can then surface a clear hint instead of guessing.
 *   - All side-effects go through the existing services (`createDocument`,
 *     `saveDocumentContent`, etc.) so audit trails and event-bus emits
 *     stay consistent with the regular write path.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '$lib/server/db';
import type { ValidatedApiKey } from '$lib/server/services/api-keys';
import { hasScope } from '$lib/server/services/api-keys';
import { documents } from '$lib/server/db/schema';
import {
	hasCollabState,
	DOCUMENT_IS_COLLABORATIVE,
	DOCUMENT_IS_COLLABORATIVE_MESSAGE,
} from '$lib/server/collaboration/collab-state';
import { createDocument, listDocuments, saveDocumentContent } from '$lib/server/services/documents';
import { dispatchDocumentUpdatedForActor } from '$lib/server/services/notify';
import {
	emitDocumentCreated,
	emitDocumentContentUpdated,
} from '$lib/server/services/document-events';
import type { ServiceActor } from '$lib/server/services/access-control';
import { getBrainCollections } from '$lib/server/services/teams';
import {
	type AccessMap,
	resolveCollectionAccess,
	canRead,
	canWrite,
	filterDocuments,
} from '$lib/server/services/api-key-access';
import {
	markdownToTiptapJson,
	tiptapJsonToMarkdown,
	tiptapJsonToPlainText,
} from '$lib/utils/markdown';

export interface BrainToolCtx {
	db: DbOrTx;
	auth: ValidatedApiKey;
	/** ADR 0003 § 7 — pre-built actor reused across the MCP session. */
	actor: ServiceActor;
	getAccessMap: () => Promise<AccessMap>;
}

export type BrainToolResult =
	| { ok: true; payload: Record<string, unknown> }
	| {
			ok: false;
			code:
				| 'INBOX_NOT_CONFIGURED'
				| 'INBOX_NOT_WRITABLE'
				| 'JOURNAL_NOT_CONFIGURED'
				| 'JOURNAL_NOT_WRITABLE'
				| 'SCOPE_DENIED'
				| 'DOCUMENT_IS_COLLABORATIVE';
			message: string;
	  };

/**
 * UTC date stamp used by `journal_append` so daily docs don't drift across
 * timezones for distributed teams. Format: "Journal YYYY-MM-DD".
 */
export function todayJournalTitle(date: Date = new Date()): string {
	const yyyy = date.getUTCFullYear();
	const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
	const dd = String(date.getUTCDate()).padStart(2, '0');
	return `Journal ${yyyy}-${mm}-${dd}`;
}

async function findDocInCollection(
	db: DbOrTx,
	teamId: string,
	collectionId: string,
	title: string
): Promise<{ id: string; content: unknown; text: string | null } | null> {
	const [row] = await db
		.select({
			id: documents.id,
			content: documents.content,
			text: documents.text,
		})
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				eq(documents.collectionId, collectionId),
				eq(documents.title, title),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	return row ?? null;
}

function existingMarkdown(doc: { content: unknown; text: string | null }): string {
	return doc.content ? tiptapJsonToMarkdown(doc.content as object) : (doc.text ?? '');
}

async function saveMarkdownBody(
	db: DbOrTx,
	actor: ServiceActor,
	id: string,
	newMarkdown: string
): Promise<void> {
	const content = markdownToTiptapJson(newMarkdown) as Record<string, unknown>;
	const plain = tiptapJsonToPlainText(content);
	const saved = await saveDocumentContent(db, actor, id, content, plain);
	// A3-H-21: brain append paths (quick_capture / journal_append into an existing
	// doc) must fire the canonical update event like every other write surface.
	emitDocumentContentUpdated(db, actor.teamId, actor.userId, id);
	// N-4: notify readers like the REST/v1 routes do (gated on a real change).
	await dispatchDocumentUpdatedForActor(db, actor, id, saved?.contentChanged ?? false);
}

function deriveTitle(content: string, fallback: string): string {
	const firstLine =
		content
			.split('\n')[0]
			?.replace(/^#+\s*/, '')
			.trim() ?? '';
	return firstLine.slice(0, 80) || fallback;
}

export interface QuickCaptureInput {
	content: string;
	mode?: 'append' | 'new';
	title?: string;
}

/**
 * Drops a thought into the team's configured inbox collection.
 *
 *   - `mode: 'append'` (default) → keeps a single rolling "Inbox" document
 *     in the inbox collection and appends a timestamped bullet.
 *   - `mode: 'new'`              → creates a fresh document per call.
 *
 * Returns INBOX_NOT_CONFIGURED when the team has no inbox collection
 * configured, INBOX_NOT_WRITABLE when the API key has no write access
 * to it, and SCOPE_DENIED when the key lacks the `write` scope.
 */
export async function quickCapture(
	ctx: BrainToolCtx,
	input: QuickCaptureInput
): Promise<BrainToolResult> {
	if (!hasScope(ctx.auth, 'write')) {
		return { ok: false, code: 'SCOPE_DENIED', message: 'API key lacks required scope: write' };
	}

	const { inboxCollectionId } = await getBrainCollections(ctx.db, ctx.auth.teamId);
	if (!inboxCollectionId) {
		return {
			ok: false,
			code: 'INBOX_NOT_CONFIGURED',
			message:
				'No inbox collection configured for this team. An admin can set one in Settings → Developers → MCP.',
		};
	}

	const am = await ctx.getAccessMap();
	if (!canWrite(resolveCollectionAccess(am, inboxCollectionId))) {
		return {
			ok: false,
			code: 'INBOX_NOT_WRITABLE',
			message:
				'API key cannot write to the configured inbox collection. Adjust the key scopes or change the inbox collection.',
		};
	}

	const mode = input.mode ?? 'append';
	const timestamp = new Date().toISOString();

	if (mode === 'new') {
		const title =
			input.title?.trim() || deriveTitle(input.content, `Capture ${timestamp.slice(0, 10)}`);
		const content = markdownToTiptapJson(input.content) as Record<string, unknown>;
		const plain = tiptapJsonToPlainText(content);
		const doc = await createDocument(ctx.db, {
			title,
			collectionId: inboxCollectionId,
			parentDocumentId: null,
			content,
			text: plain,
			emoji: null,
			teamId: ctx.auth.teamId,
			createdById: ctx.auth.userId,
		});
		emitDocumentCreated(ctx.db, ctx.auth.teamId, ctx.auth.userId, doc);
		return {
			ok: true,
			payload: {
				status: 'created',
				mode: 'new',
				id: doc.id,
				title: doc.title,
				collectionId: inboxCollectionId,
			},
		};
	}

	const inboxTitle = 'Inbox';
	const entryBlock = `- _${timestamp}_ — ${input.content.trim()}`;
	const existing = await findDocInCollection(
		ctx.db,
		ctx.auth.teamId,
		inboxCollectionId,
		inboxTitle
	);

	if (existing) {
		// Stage 0 guard: appending to a collaborative doc would only touch
		// documents.content and be silently overwritten by the Yjs mirror.
		if (await hasCollabState(ctx.db, existing.id)) {
			return {
				ok: false,
				code: DOCUMENT_IS_COLLABORATIVE,
				message: DOCUMENT_IS_COLLABORATIVE_MESSAGE,
			};
		}
		const current = existingMarkdown(existing).trimEnd();
		const next = current.length === 0 ? entryBlock : `${current}\n\n${entryBlock}`;
		await saveMarkdownBody(ctx.db, ctx.actor, existing.id, next);
		return {
			ok: true,
			payload: {
				status: 'appended',
				mode: 'append',
				id: existing.id,
				title: inboxTitle,
				collectionId: inboxCollectionId,
				at: timestamp,
			},
		};
	}

	const initialContent = markdownToTiptapJson(entryBlock) as Record<string, unknown>;
	const initialPlain = tiptapJsonToPlainText(initialContent);
	const doc = await createDocument(ctx.db, {
		title: inboxTitle,
		collectionId: inboxCollectionId,
		parentDocumentId: null,
		content: initialContent,
		text: initialPlain,
		emoji: '📥',
		teamId: ctx.auth.teamId,
		createdById: ctx.auth.userId,
	});
	emitDocumentCreated(ctx.db, ctx.auth.teamId, ctx.auth.userId, doc);
	return {
		ok: true,
		payload: {
			status: 'created',
			mode: 'append',
			id: doc.id,
			title: doc.title,
			collectionId: inboxCollectionId,
			at: timestamp,
		},
	};
}

export interface JournalAppendInput {
	content: string;
	date?: string;
	heading?: string;
}

/**
 * Appends to today's "Journal YYYY-MM-DD" doc in the team's journal
 * collection, creating it on the first call of the day. Falls back to
 * the inbox collection when no journal collection is configured.
 */
export async function journalAppend(
	ctx: BrainToolCtx,
	input: JournalAppendInput
): Promise<BrainToolResult> {
	if (!hasScope(ctx.auth, 'write')) {
		return { ok: false, code: 'SCOPE_DENIED', message: 'API key lacks required scope: write' };
	}

	const cfg = await getBrainCollections(ctx.db, ctx.auth.teamId);
	const target = cfg.journalCollectionId ?? cfg.inboxCollectionId;
	if (!target) {
		return {
			ok: false,
			code: 'JOURNAL_NOT_CONFIGURED',
			message:
				'No journal (or inbox fallback) collection configured. An admin can set one in Settings → Developers → MCP.',
		};
	}

	const am = await ctx.getAccessMap();
	if (!canWrite(resolveCollectionAccess(am, target))) {
		return {
			ok: false,
			code: 'JOURNAL_NOT_WRITABLE',
			message: 'API key cannot write to the configured journal collection.',
		};
	}

	const targetDate = input.date ? new Date(`${input.date}T00:00:00Z`) : new Date();
	const docTitle = todayJournalTitle(targetDate);
	const timestamp = new Date().toISOString();
	const parts: string[] = [];
	if (input.heading?.trim()) parts.push(`### ${input.heading.trim()}`);
	parts.push(input.content.trim());
	parts.push(`_${timestamp}_`);
	const entryBlock = parts.join('\n\n');

	const existing = await findDocInCollection(ctx.db, ctx.auth.teamId, target, docTitle);
	if (existing) {
		// Stage 0 guard: appending to a collaborative doc would only touch
		// documents.content and be silently overwritten by the Yjs mirror.
		if (await hasCollabState(ctx.db, existing.id)) {
			return {
				ok: false,
				code: DOCUMENT_IS_COLLABORATIVE,
				message: DOCUMENT_IS_COLLABORATIVE_MESSAGE,
			};
		}
		const current = existingMarkdown(existing).trimEnd();
		const next = current.length === 0 ? entryBlock : `${current}\n\n${entryBlock}`;
		await saveMarkdownBody(ctx.db, ctx.actor, existing.id, next);
		return {
			ok: true,
			payload: {
				status: 'appended',
				id: existing.id,
				title: docTitle,
				collectionId: target,
				at: timestamp,
			},
		};
	}

	const content = markdownToTiptapJson(entryBlock) as Record<string, unknown>;
	const plain = tiptapJsonToPlainText(content);
	const doc = await createDocument(ctx.db, {
		title: docTitle,
		collectionId: target,
		parentDocumentId: null,
		content,
		text: plain,
		emoji: '📓',
		teamId: ctx.auth.teamId,
		createdById: ctx.auth.userId,
	});
	emitDocumentCreated(ctx.db, ctx.auth.teamId, ctx.auth.userId, doc);
	return {
		ok: true,
		payload: {
			status: 'created',
			id: doc.id,
			title: docTitle,
			collectionId: target,
			at: timestamp,
		},
	};
}

export interface RecentActivityInput {
	days?: number;
	collectionId?: string;
	limit?: number;
}

/**
 * Lists documents updated within the lookback window. Body is intentionally
 * NOT returned — keeps the LLM tool output compact (one line per doc).
 */
export async function recentActivity(
	ctx: BrainToolCtx,
	input: RecentActivityInput
): Promise<BrainToolResult> {
	if (!hasScope(ctx.auth, 'read')) {
		return { ok: false, code: 'SCOPE_DENIED', message: 'API key lacks required scope: read' };
	}

	const am = await ctx.getAccessMap();

	if (input.collectionId && !canRead(resolveCollectionAccess(am, input.collectionId))) {
		return { ok: true, payload: { count: 0, days: input.days ?? 7, documents: [] } };
	}

	const lookback = input.days ?? 7;
	const updatedSince = new Date(Date.now() - lookback * 86_400_000);
	// A3-H-14: both layers — owner restricted-collection ACL (access) AND the
	// API-key scope (filterDocuments). The AccessMap models only key scope.
	let docs = await listDocuments(ctx.db, ctx.auth.teamId, {
		collectionId: input.collectionId,
		updatedSince,
		limit: input.limit ?? 30,
		access: ctx.actor,
	});
	docs = filterDocuments(am, docs);

	return {
		ok: true,
		payload: {
			days: lookback,
			count: docs.length,
			documents: docs.map((d) => ({
				id: d.id,
				title: d.title,
				emoji: d.emoji,
				collectionId: d.collectionId,
				lastModifiedById: d.lastModifiedById,
				publishedAt: d.publishedAt?.toISOString() ?? null,
				updatedAt: d.updatedAt.toISOString(),
			})),
		},
	};
}
