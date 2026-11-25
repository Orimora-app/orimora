import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	stripWrappingCodeBlock,
	looksLikeHtml,
	rewriteMermaidFences,
	streamAiChat,
	AiStreamError,
	AiNotConfiguredError,
	aiErrorFromResponse,
} from './ai-insert';
import { AI_NOT_CONFIGURED } from '#lib/shared/ai-errors.ts';

describe('ai-insert — stripWrappingCodeBlock', () => {
	it('unwraps a whole-response ```html fence', () => {
		expect(stripWrappingCodeBlock('```html\n<p>hi</p>\n```')).toBe('<p>hi</p>');
	});

	it('unwraps ```markdown / ```md / bare ``` prose fences', () => {
		expect(stripWrappingCodeBlock('```markdown\n# Title\n```')).toBe('# Title');
		expect(stripWrappingCodeBlock('```\nplain\n```')).toBe('plain');
	});

	it('leaves real code fences (typescript/bash) untouched', () => {
		const code = '```typescript\nconst x = 1;\n```';
		expect(stripWrappingCodeBlock(code)).toBe(code);
	});

	it('leaves text without a wrapping fence untouched', () => {
		expect(stripWrappingCodeBlock('just text')).toBe('just text');
		expect(stripWrappingCodeBlock('text with ```inline``` bits')).toBe(
			'text with ```inline``` bits'
		);
	});
});

describe('ai-insert — looksLikeHtml', () => {
	it('is true when the text starts with a block-level HTML tag', () => {
		expect(looksLikeHtml('<h2>Heading</h2>')).toBe(true);
		expect(looksLikeHtml('  <p>para</p>')).toBe(true);
		expect(looksLikeHtml('<ul><li>a</li></ul>')).toBe(true);
	});

	it('is false for Markdown / plain text', () => {
		expect(looksLikeHtml('# Heading')).toBe(false);
		expect(looksLikeHtml('just a sentence')).toBe(false);
		expect(looksLikeHtml('- list item')).toBe(false);
	});
});

describe('ai-insert — rewriteMermaidFences', () => {
	it('rewrites a rendered mermaid code block into a mermaid node, decoding entities', () => {
		const html = '<pre><code class="language-mermaid">graph TD; A--&gt;B</code></pre>';
		const out = rewriteMermaidFences(html);
		expect(out).toContain('data-mermaid-block=""');
		// &gt; decoded to > then re-encoded for the attribute → &gt; again.
		expect(out).toContain('data-mermaid-source="graph TD; A--&gt;B"');
		expect(out).not.toContain('<pre>');
	});

	it('leaves non-mermaid code blocks untouched', () => {
		const html = '<pre><code class="language-ts">const x = 1;</code></pre>';
		expect(rewriteMermaidFences(html)).toBe(html);
	});
});

describe('ai-insert — streamAiChat (SSE)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	/** Builds a mock fetch Response whose body streams the given SSE events. */
	function sseResponse(events: Array<Record<string, unknown>>) {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				const enc = new TextEncoder();
				for (const e of events) {
					controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n`));
				}
				controller.close();
			},
		});
		return { ok: true, body } as unknown as Response;
	}

	function stubFetch(response: unknown) {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
	}

	it('accumulates deltas and resolves on done (not partial)', async () => {
		stubFetch(
			sseResponse([
				{ type: 'delta', content: 'Hel' },
				{ type: 'delta', content: 'lo' },
				{ type: 'done', markdown: 'Hello', truncated: false },
			])
		);
		const deltas: string[] = [];
		const result = await streamAiChat({
			message: 'hi',
			onDelta: (_d, acc) => deltas.push(acc),
		});
		expect(result).toEqual({ markdown: 'Hello', truncated: false, partial: false });
		expect(deltas).toEqual(['Hel', 'Hello']);
	});

	it('reports the finalizing state via onState', async () => {
		stubFetch(
			sseResponse([
				{ type: 'delta', content: 'x' },
				{ type: 'finalizing' },
				{ type: 'done', markdown: 'x' },
			])
		);
		const states: string[] = [];
		await streamAiChat({ message: 'hi', onState: (s) => states.push(s) });
		expect(states).toEqual(['finalizing']);
	});

	it('propagates the truncated flag from done', async () => {
		stubFetch(sseResponse([{ type: 'done', markdown: 'cut', truncated: true }]));
		const result = await streamAiChat({ message: 'hi' });
		expect(result.truncated).toBe(true);
	});

	it('returns partial content on a cancelled event', async () => {
		stubFetch(
			sseResponse([
				{ type: 'delta', content: 'half' },
				{ type: 'cancelled', markdown: 'half' },
			])
		);
		const result = await streamAiChat({ message: 'hi' });
		expect(result).toEqual({ markdown: 'half', truncated: false, partial: true });
	});

	it('throws AiStreamError carrying partial content on a server error event', async () => {
		stubFetch(
			sseResponse([
				{ type: 'delta', content: 'so far' },
				{ type: 'error', message: 'rate limited', markdown: 'so far', partial: true },
			])
		);
		await expect(streamAiChat({ message: 'hi' })).rejects.toMatchObject({
			name: 'AiStreamError',
			message: 'rate limited',
			markdown: 'so far',
			partial: true,
		});
	});

	it('AiStreamError is a real Error subclass (callers can catch it as Error)', async () => {
		stubFetch(sseResponse([{ type: 'error', message: 'boom', partial: false }]));
		await expect(streamAiChat({ message: 'hi' })).rejects.toBeInstanceOf(AiStreamError);
		await expect(streamAiChat({ message: 'hi' })).rejects.toBeInstanceOf(Error);
	});

	it('throws with the server error message when the request is not ok', async () => {
		stubFetch({ ok: false, status: 503, json: async () => ({ error: 'unavailable' }) });
		await expect(streamAiChat({ message: 'hi' })).rejects.toThrow('unavailable');
	});
});

describe('ai-insert — aiErrorFromResponse', () => {
	it('should use the message of a SvelteKit error response', () => {
		const err = aiErrorFromResponse(429, { message: 'AI rate limit exceeded.' });

		expect(err).not.toBeInstanceOf(AiNotConfiguredError);
		expect(err.message).toBe('AI rate limit exceeded.');
	});

	it('should accept the { error } shape as well', () => {
		expect(aiErrorFromResponse(400, { error: 'Invalid request' }).message).toBe(
			'Invalid request'
		);
	});

	it('should return AiNotConfiguredError for the AI_NOT_CONFIGURED code', () => {
		const err = aiErrorFromResponse(422, {
			message: 'No AI provider configured.',
			code: AI_NOT_CONFIGURED,
		});

		expect(err).toBeInstanceOf(AiNotConfiguredError);
		expect(err.message).toBe('No AI provider configured.');
	});

	it('should fall back to the status when the body explains nothing', () => {
		expect(aiErrorFromResponse(502, null).message).toBe('AI request failed (HTTP 502)');
		expect(aiErrorFromResponse(500, { message: '  ' }).message).toBe(
			'AI request failed (HTTP 500)'
		);
		expect(aiErrorFromResponse(500, 'gateway timeout').message).toBe(
			'AI request failed (HTTP 500)'
		);
	});
});
