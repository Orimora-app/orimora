import { AI_NOT_CONFIGURED } from '#lib/shared/ai-errors.ts';
import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { getDefaultLlmConfig, getLlmConfigForUse } from '#lib/server/services/llm-configs.ts';
import { createProvider } from '#lib/server/ai/index.ts';
import type { StopReason } from '#lib/server/ai/index.ts';
import { logger } from '#lib/server/logger.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';

const AI_RATE_LIMIT_MAX = 20;
const AI_RATE_LIMIT_WINDOW_SEC = 60;
/**
 * Default token cap when an LLM config has no explicit `maxTokens` override.
 * Was 8192 — too tight for modern models (Sonnet 4: 64K, Gemini 2.5: 65K,
 * GPT-4.1: 32K). 16384 covers ≈12k words of Markdown which is enough for
 * even long document rewrites without runaway cost.
 */
const DEFAULT_MAX_TOKENS = 16_384;

const CONTEXT_TYPES = ['none', 'selection', 'document'] as const;
type ContextType = (typeof CONTEXT_TYPES)[number];

const schema = z.object({
	/** The user's message / prompt. */
	message: z.string().min(1).max(4000),
	/** The document/selection text to act on. */
	context: z.string().max(12000).optional(),
	/** How the context should be treated by the AI. */
	contextType: z.enum(CONTEXT_TYPES).optional().default('none'),
	/** Use a specific LLM config. Falls back to the team default. */
	configId: z.string().uuid().optional(),
});

/**
 * Builds a system prompt tailored to the context type.
 * - none: generic writing assistant
 * - selection: AI works only on the provided selection text
 * - document: AI works on the full document, returns a complete revision
 */
function buildSystemPrompt(contextType: ContextType, context?: string): string {
	const base = [
		'You are a helpful writing assistant embedded in a knowledge base editor.',
		'',
		'## Output format (HARD RULES — do not violate)',
		'1. Respond in **GitHub-flavored Markdown ONLY**. Never use raw HTML tags.',
		'   - Use `# Heading`, `## Heading`, never `<h1>`, `<h2>`.',
		'   - Use `**bold**`, `*italic*`, never `<strong>`, `<em>`.',
		'   - Use `- item` for bullet lists, never `<ul>`/`<li>`.',
		'   - Use ```` ``` ```` fences for code, never `<pre>`/`<code>`.',
		'   - Use `> quote` for blockquotes, never `<blockquote>`.',
		'2. Do NOT wrap your entire answer in a fenced code block (```...```) unless the user explicitly asked you to generate code. NEVER use ```html, ```markdown, or similar wrappers around prose answers — write the Markdown directly.',
		'3. Do NOT prefix the answer with phrases like "Here is" / "Sure" / "Of course". Start directly with the content.',
		'4. Use headings, bullet lists, code blocks, and tables where they genuinely improve structure — not as decoration.',
		'5. Match the language of the user message and any provided context.',
	];

	if (contextType === 'selection' && context) {
		return [
			...base,
			'',
			'The user has selected the following text and wants you to work on it:',
			'',
			'---',
			context,
			'---',
			'',
			'Return ONLY the revised/improved version of that text — no extra explanation, no preamble.',
			'Preserve the original meaning unless the user explicitly asks for a rewrite.',
		].join('\n');
	}

	if (contextType === 'document' && context) {
		return [
			...base,
			'',
			'The user wants to work on the following document:',
			'',
			'---',
			context,
			'---',
			'',
			'Unless the user asks only for a partial change, return the complete revised document.',
			'Preserve headings and structure of the original.',
		].join('\n');
	}

	// contextType === 'none' or no context provided
	return base.join('\n');
}

/** POST /api/ai/chat – returns an SSE stream of text deltas, then a final `blocks` event. */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	const { db } = event.locals;

	// F-08-005: cost-control gate. The per-user rate limit below caps spend
	// per active user; this capability lets admins disable AI for an entire
	// group (typically Viewers + Members of cost-sensitive teams) without
	// touching the team-wide AI configuration.
	if (!can(capabilityUser, 'ai.use')) {
		throw error(403, 'AI is disabled for your role.');
	}

	// Per-user rate limit: 20 requests per minute. Cost-bound endpoint —
	// fail-closed on Redis-down (F-03-012) to prevent uncapped LLM spend
	// during a Redis outage.
	const { allowed } = await checkRateLimit(`ai:chat:${user.id}`, {
		max: AI_RATE_LIMIT_MAX,
		window: AI_RATE_LIMIT_WINDOW_SEC,
		failClosed: true,
	});
	if (!allowed) {
		throw error(429, `AI rate limit exceeded. Max ${AI_RATE_LIMIT_MAX} requests per minute.`);
	}

	const body = await event.request.json().catch(() => null);
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid request');

	const { message, context, contextType, configId } = parsed.data;

	const cfg = configId
		? await getLlmConfigForUse(db, configId, user.teamId)
		: await getDefaultLlmConfig(db, user.teamId);

	if (!cfg) {
		throw error(422, 'No AI provider configured. Add one in Settings → AI.', {
			code: AI_NOT_CONFIGURED,
		});
	}

	const provider = createProvider(cfg);

	const messages: Array<{ role: 'system' | 'user'; content: string }> = [];

	const systemContent = buildSystemPrompt(contextType, context);
	messages.push({ role: 'system', content: systemContent });
	messages.push({ role: 'user', content: message });

	const controller = new AbortController();
	event.request.signal.addEventListener('abort', () => controller.abort());

	const ipAddress = event.getClientAddress();

	const stream = new ReadableStream({
		async start(controller_) {
			const encoder = new TextEncoder();
			let closed = false;

			const send = (data: object): boolean => {
				if (closed) return false;
				try {
					controller_.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
					return true;
				} catch {
					closed = true;
					return false;
				}
			};

			// SSE keep-alive: some proxies (and certain dev middleware) close
			// idle connections. An SSE comment every 15 s keeps the line open
			// without disturbing the client's event parser.
			const heartbeat = setInterval(() => {
				if (closed) return;
				try {
					controller_.enqueue(encoder.encode(': keep-alive\n\n'));
				} catch {
					closed = true;
				}
			}, 15_000);

			let fullText = '';
			let failureMessage: string | null = null;
			let aborted = false;
			let stopReason: StopReason = 'stop';

			try {
				// We drive the generator manually to capture the final `return` value
				// (StopReason) — `for await` would swallow it.
				const iter = provider.stream(messages, {
					signal: controller.signal,
					maxTokens: cfg.maxTokens ?? DEFAULT_MAX_TOKENS,
				});
				while (true) {
					const result = await iter.next();
					if (result.done) {
						stopReason = result.value?.stopReason ?? 'stop';
						break;
					}
					fullText += result.value;
					if (!send({ type: 'delta', content: result.value })) break;
				}
			} catch (err) {
				if ((err as Error)?.name === 'AbortError') {
					aborted = true;
				} else {
					failureMessage =
						(err as Error)?.message ?? 'Streaming failed. Please try again.';
					stopReason = 'error';
					logger.error('AI stream error', { error: err, partialLength: fullText.length });
				}
			} finally {
				clearInterval(heartbeat);
			}

			const truncated = stopReason === 'length';

			// Terminal event – always send it so the client knows unambiguously
			// that the stream is over. The Markdown-to-TipTap-JSON conversion is
			// handled by the client (tiptap-markdown is loaded in the editor). This
			// saves the expensive JSDOM parsing on the server for long responses
			// and guarantees that the user can insert partial responses too.
			if (aborted) {
				send({ type: 'cancelled', markdown: fullText, partial: true });
			} else if (failureMessage) {
				send({
					type: 'error',
					message: failureMessage,
					markdown: fullText,
					partial: fullText.length > 0,
				});
			} else {
				if (fullText.length === 0) {
					// Completed successfully, but no content. Common causes:
					// - the provider's content filter
					// - empty model output (rare provider bug)
					// - the model only sent stop tokens
					// → send `done` with empty markdown (not `error`) so the
					//   client shows its localized empty state (m.ai_empty_response)
					//   instead of a raw, non-localized provider string.
					//   The stop reason stays in the log for diagnostics.
					logger.warn('AI stream completed with empty content', {
						provider: cfg.provider,
						model: cfg.model,
						stopReason,
						userId: user.id,
					});
					send({ type: 'done', markdown: '', partial: false, truncated });
				} else {
					send({ type: 'done', markdown: fullText, partial: false, truncated });
				}
			}

			// Audit log: record AI usage (fire-and-forget)
			logAuditEvent(db, {
				teamId: user.teamId,
				actorId: user.id,
				action: 'ai.chat',
				resourceType: 'ai_config',
				resourceId: cfg.id,
				metadata: {
					provider: cfg.provider,
					model: cfg.model,
					contextType,
					promptTokensEstimate: Math.ceil((systemContent.length + message.length) / 4),
					responseTokensEstimate: Math.ceil(fullText.length / 4),
					maxTokens: cfg.maxTokens ?? DEFAULT_MAX_TOKENS,
					stopReason,
					truncated,
					aborted,
					failed: failureMessage !== null,
				},
				ipAddress,
			}).catch((e) => logger.warn('Failed to write AI audit log', { error: e }));

			closed = true;
			try {
				controller_.close();
			} catch {
				// already closed
			}
		},
		cancel() {
			controller.abort();
		},
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache, no-store',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		},
	});
};
