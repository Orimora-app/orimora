/**
 * MCP body-write seam (see `audit/2026-06-27-mcp-collab-write-yjs-design.md`,
 * §6 Stufe 1, E1/E2). The MCP tools are shared by two transports running in
 * different processes, so they must not hard-wire how a body write happens:
 *
 *   - HTTP-MCP runs in the app process with the Hocuspocus authority → the
 *     in-process service writes through the Yjs CRDT (Body-Command Port).
 *   - stdio-MCP runs in a separate process → it must NOT open a second
 *     Hocuspocus. Until B2 adds the RPC transport it keeps the legacy direct
 *     write, guarded against collaboratively edited docs (no silent loss).
 *
 * Both implementations expose the same semantic operations and return a
 * discriminated outcome the tools map to their MCP error envelopes.
 */
import type { Server } from '@hocuspocus/server';
import type { DbOrTx } from '#lib/server/db/index.ts';
import type { DocumentUpdateActor } from '#lib/server/db/schema/index.ts';
import type { ServiceActor } from '#lib/server/services/access-control.ts';
import {
	CollaborativeBodyError,
	saveDocumentContent,
} from '#lib/server/services/legacy-body-write.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { hasCollabState } from '#lib/server/collaboration/collab-state.ts';
import { analyzeMarkdownFidelity } from '#lib/server/utils/markdown-fidelity.ts';
import {
	replaceDocumentBody,
	appendMarkdownToBody,
	prependMarkdownToBody,
	insertMarkdownAfterHeading,
	patchDocumentBody,
	HeadingNotFoundError,
	type DocJson,
} from '#lib/server/collaboration/document-body-service.ts';
import {
	patchContent,
	PatchAnchorAmbiguousError,
	PatchAnchorNotFoundError,
	PatchAnchorUnsafeError,
} from '#lib/server/collaboration/document-body-patch.ts';
import {
	markdownToTiptapJson,
	tiptapJsonToMarkdown,
	tiptapJsonToPlainText,
} from '#lib/utils/markdown.ts';

/** Result of a body write across either transport. */
export type BodyWriteOutcome =
	| { status: 'ok' }
	| { status: 'not_found' }
	| { status: 'collaborative' }
	| { status: 'heading_not_found' }
	/** MCP-B: the anchor is gone — the passage changed since the caller read it. */
	| { status: 'anchor_not_found' }
	/** MCP-B: the anchor is not unique; the caller must add context. */
	| { status: 'anchor_ambiguous'; matches: number }
	/** MCP-B: applying it would destroy content (spans math/mention or partial blocks). */
	| { status: 'anchor_unsafe'; reason: string }
	/** MCP-A: this transport would have to round-trip the body through Markdown. */
	| { status: 'lossy_body'; types: string[] };

/** Maps the patch transform's errors to their transport-neutral outcome. */
export function patchErrorOutcome(err: unknown): BodyWriteOutcome | null {
	if (err instanceof PatchAnchorNotFoundError) return { status: 'anchor_not_found' };
	if (err instanceof PatchAnchorAmbiguousError)
		return { status: 'anchor_ambiguous', matches: err.matches };
	if (err instanceof PatchAnchorUnsafeError)
		return { status: 'anchor_unsafe', reason: err.message };
	return null;
}

export interface McpBodyService {
	replace(actor: ServiceActor, id: string, content: DocJson): Promise<BodyWriteOutcome>;
	append(actor: ServiceActor, id: string, markdown: string): Promise<BodyWriteOutcome>;
	prepend(actor: ServiceActor, id: string, markdown: string): Promise<BodyWriteOutcome>;
	insertAfterHeading(
		actor: ServiceActor,
		id: string,
		heading: string,
		markdown: string
	): Promise<BodyWriteOutcome>;
	patch(
		actor: ServiceActor,
		id: string,
		oldStr: string,
		newStr: string,
		opts?: { replaceAll?: boolean }
	): Promise<BodyWriteOutcome>;
}

const OK: BodyWriteOutcome = { status: 'ok' };
const NOT_FOUND: BodyWriteOutcome = { status: 'not_found' };
const COLLABORATIVE: BodyWriteOutcome = { status: 'collaborative' };

/**
 * In-process (HTTP-MCP): every change goes through the Body-Command Port, so
 * collaboratively edited docs are written via the CRDT, not overwritten.
 * `opts.server` injects a test-bound collaboration server; `opts.credential`
 * is the API key or OAuth client the request authenticated with.
 */
export function createInProcessBodyService(
	db: DbOrTx,
	opts?: { server?: Server; credential?: DocumentUpdateActor }
): McpBodyService {
	// Origin 'mcp' and the caller's credential tag every write in the
	// collaborative-history log (Option C).
	const portOpts: { server?: Server; origin: 'mcp'; credential?: DocumentUpdateActor } = {
		origin: 'mcp',
		...(opts?.server ? { server: opts.server } : {}),
		...(opts?.credential ? { credential: opts.credential } : {}),
	};
	return {
		async replace(actor, id, content) {
			return (await replaceDocumentBody(db, actor, id, content, portOpts)) ? OK : NOT_FOUND;
		},
		async append(actor, id, markdown) {
			return (await appendMarkdownToBody(db, actor, id, markdown, portOpts)) ? OK : NOT_FOUND;
		},
		async prepend(actor, id, markdown) {
			return (await prependMarkdownToBody(db, actor, id, markdown, portOpts))
				? OK
				: NOT_FOUND;
		},
		async insertAfterHeading(actor, id, heading, markdown) {
			try {
				const r = await insertMarkdownAfterHeading(
					db,
					actor,
					id,
					heading,
					markdown,
					portOpts
				);
				return r ? OK : NOT_FOUND;
			} catch (err) {
				if (err instanceof HeadingNotFoundError) return { status: 'heading_not_found' };
				throw err;
			}
		},
		async patch(actor, id, oldStr, newStr, opts) {
			try {
				const r = await patchDocumentBody(db, actor, id, oldStr, newStr, {
					...portOpts,
					replaceAll: opts?.replaceAll,
				});
				return r ? OK : NOT_FOUND;
			} catch (err) {
				const outcome = patchErrorOutcome(err);
				if (outcome) return outcome;
				throw err;
			}
		},
	};
}

/** Serializes a document body to canonical Markdown for legacy partial edits. */
function existingMarkdown(doc: { content: unknown; text: string | null }): string {
	return doc.content ? tiptapJsonToMarkdown(doc.content as object) : (doc.text ?? '');
}

/**
 * Inserts `markdown` after the first heading whose text matches `heading`
 * (case-insensitive, trimmed). Returns the new Markdown, or null when no
 * heading matches — the legacy line-based equivalent of the Port transform.
 */
function insertAfterHeadingMarkdown(
	current: string,
	heading: string,
	markdown: string
): string | null {
	const target = heading.trim().toLowerCase();
	const lines = current.split('\n');
	const headingRegex = /^(#{1,6})\s+(.*?)\s*$/;
	let matchIdx = -1;
	for (let i = 0; i < lines.length; i++) {
		const m = headingRegex.exec(lines[i] ?? '');
		if (m && (m[2] ?? '').trim().toLowerCase() === target) {
			matchIdx = i;
			break;
		}
	}
	if (matchIdx === -1) return null;
	const before = lines.slice(0, matchIdx + 1).join('\n');
	const after = lines
		.slice(matchIdx + 1)
		.join('\n')
		.replace(/^\n+/, '');
	const parts = [before, markdown];
	if (after.length > 0) parts.push(after);
	return parts.join('\n\n');
}

/**
 * Out-of-process (stdio-MCP): refuses writes to collaboratively edited docs
 * (until B2's RPC transport), else applies the legacy direct write — the same
 * Markdown-level behavior the tools had before the Port.
 */
export function createGuardedLegacyBodyService(db: DbOrTx): McpBodyService {
	async function writeFull(
		actor: ServiceActor,
		id: string,
		content: DocJson
	): Promise<BodyWriteOutcome> {
		try {
			const saved = await saveDocumentContent(
				db,
				actor,
				id,
				content,
				tiptapJsonToPlainText(content)
			);
			return saved ? OK : NOT_FOUND;
		} catch (err) {
			// Became collaborative after the early check below: refuse, do not overwrite.
			if (err instanceof CollaborativeBodyError) return COLLABORATIVE;
			throw err;
		}
	}

	async function editMarkdown(
		actor: ServiceActor,
		id: string,
		transform: (existing: string) => string | null
	): Promise<BodyWriteOutcome> {
		if (await hasCollabState(db, id)) return COLLABORATIVE;
		const doc = await findDocument(db, id, actor.teamId);
		if (!doc) return NOT_FOUND;
		// MCP-A (critic MITTEL-3): this path round-trips the EXISTING body through
		// Markdown, so appending to a document with callouts/math/comments would
		// destroy them. The in-process Port never does this (it only parses the new
		// chunk) — here we must refuse instead of losing content silently.
		const fidelity = analyzeMarkdownFidelity(doc.content);
		if (!fidelity.lossless) {
			return { status: 'lossy_body', types: fidelity.missingTypes };
		}
		const next = transform(existingMarkdown(doc));
		if (next === null) return { status: 'heading_not_found' };
		return writeFull(actor, id, markdownToTiptapJson(next) as DocJson);
	}

	return {
		async replace(actor, id, content) {
			if (await hasCollabState(db, id)) return COLLABORATIVE;
			return writeFull(actor, id, content);
		},
		append(actor, id, markdown) {
			return editMarkdown(actor, id, (current) => {
				const base = current.trimEnd();
				return base.length === 0 ? markdown : `${base}\n\n${markdown}`;
			});
		},
		prepend(actor, id, markdown) {
			return editMarkdown(actor, id, (current) => {
				const base = current.trimStart();
				return base.length === 0 ? markdown : `${markdown}\n\n${base}`;
			});
		},
		insertAfterHeading(actor, id, heading, markdown) {
			return editMarkdown(actor, id, (current) =>
				insertAfterHeadingMarkdown(current, heading, markdown)
			);
		},
		/**
		 * MCP-B without the CRDT: patches the stored ProseMirror JSON directly —
		 * still structural (never a Markdown round-trip of the existing body), and
		 * still refused for collaboratively edited documents.
		 */
		async patch(actor, id, oldStr, newStr, opts) {
			if (await hasCollabState(db, id)) return COLLABORATIVE;
			const doc = await findDocument(db, id, actor.teamId);
			if (!doc) return NOT_FOUND;
			const current = (doc.content ?? { type: 'doc', content: [] }) as DocJson;
			try {
				const next = patchContent(current, oldStr, newStr, {
					replaceAll: opts?.replaceAll,
				});
				return writeFull(actor, id, next);
			} catch (err) {
				const outcome = patchErrorOutcome(err);
				if (outcome) return outcome;
				throw err;
			}
		},
	};
}

/**
 * Out-of-process (stdio-MCP, B2): forwards each body command to the app's
 * internal RPC endpoint, which applies it through the in-process Port. The
 * `actor` is intentionally ignored — the endpoint re-derives and re-authorizes
 * the actor from the authenticated API key, never trusting the caller. Used when
 * the stdio server is configured with the app URL; otherwise it falls back to
 * the guarded-legacy service.
 */
export function createRemoteBodyService(opts: { apiUrl: string; apiKey: string }): McpBodyService {
	const endpoint = `${opts.apiUrl.replace(/\/+$/, '')}/api/internal/body-command`;

	async function call(
		op: 'replace' | 'append' | 'prepend' | 'insert_after_heading' | 'patch',
		documentId: string,
		payload: {
			content?: DocJson;
			markdown?: string;
			heading?: string;
			oldStr?: string;
			newStr?: string;
			replaceAll?: boolean;
		}
	): Promise<BodyWriteOutcome> {
		const res = await fetch(endpoint, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${opts.apiKey}`,
			},
			body: JSON.stringify({ op, documentId, ...payload }),
		});
		if (!res.ok) {
			// 401/403/400 from the endpoint are auth/validation failures, not domain
			// outcomes — surface them so the tool reports an error rather than a write.
			const detail = await res.text().catch(() => '');
			throw new Error(
				`body-command '${op}' rejected (${res.status})${detail ? `: ${detail}` : ''}`
			);
		}
		const data = (await res.json()) as {
			status?: BodyWriteOutcome['status'];
			matches?: number;
			reason?: string;
			types?: string[];
		};
		switch (data.status) {
			case 'ok':
			case 'not_found':
			case 'collaborative':
			case 'heading_not_found':
			case 'anchor_not_found':
				return { status: data.status };
			case 'lossy_body':
				return { status: 'lossy_body', types: data.types ?? [] };
			case 'anchor_ambiguous':
				return { status: 'anchor_ambiguous', matches: data.matches ?? 0 };
			case 'anchor_unsafe':
				return { status: 'anchor_unsafe', reason: data.reason ?? 'unsafe anchor' };
			default:
				throw new Error(
					`body-command '${op}' returned an unexpected status: ${data.status}`
				);
		}
	}

	return {
		replace: (_actor, id, content) => call('replace', id, { content }),
		append: (_actor, id, markdown) => call('append', id, { markdown }),
		prepend: (_actor, id, markdown) => call('prepend', id, { markdown }),
		insertAfterHeading: (_actor, id, heading, markdown) =>
			call('insert_after_heading', id, { heading, markdown }),
		patch: (_actor, id, oldStr, newStr, opts) =>
			call('patch', id, { oldStr, newStr, replaceAll: opts?.replaceAll }),
	};
}
