import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { getDefaultLlmConfig, getLlmConfigForUse } from '$lib/server/services/llm-configs';
import { createProvider } from '$lib/server/ai';
import type { StopReason } from '$lib/server/ai';
import { logger } from '$lib/server/logger';
import { checkRateLimit } from '$lib/server/rate-limit';
import { logAuditEvent } from '$lib/server/services/audit';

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
		throw error(422, 'No AI provider configured. Add one in Settings → AI.');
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

			// SSE keep-alive: Einige Proxies (und manche Dev-Middleware) schließen
			// idle Connections. Ein SSE-Kommentar alle 15 s hält die Leitung offen,
			// ohne den Event-Parser des Clients zu stören.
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
				// Wir treiben den Generator manuell, um den finalen `return`-Wert
				// (StopReason) abzugreifen — `for await` würde ihn verschlucken.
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

			// Terminales Event – immer senden, damit der Client eindeutig weiß,
			// dass der Stream vorbei ist. Die Markdown-Konvertierung zu TipTap-JSON
			// übernimmt der Client (tiptap-markdown ist im Editor geladen). Das
			// spart serverseitig die teure JSDOM-Parserei bei langen Antworten
			// und garantiert, dass der User auch partielle Antworten einfügen kann.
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
					// Erfolgreich beendet, aber kein Inhalt. Häufige Ursachen:
					// - Content-Filter des Providers
					// - Leeres Modell-Output (seltener Provider-Bug)
					// - Das Modell hat nur Stop-Token gesendet
					// → Als Fehler zurückgeben statt leere Box, damit der User
					//   einen verwertbaren Hinweis bekommt.
					logger.warn('AI stream completed with empty content', {
						provider: cfg.provider,
						model: cfg.model,
						stopReason,
						userId: user.id,
					});
					send({
						type: 'error',
						message: `The model returned an empty response (stop reason: ${stopReason}). This can happen when the content filter blocks the request or the model has no output for this prompt. Try rephrasing your request.`,
						markdown: '',
						partial: false,
					});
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
