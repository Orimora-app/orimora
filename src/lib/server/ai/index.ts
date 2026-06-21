import type { AIProvider } from './types';
import { OpenAICompatProvider, testOpenAICompatConnection } from './openai-compat';
import { AnthropicProvider, testAnthropicConnection } from './anthropic';
import { GoogleProvider, testGoogleConnection } from './google';
import { aiProviderFetch } from './outbound';
import type { AiProvider } from '../db/schema/llm-configs';

export type { AIProvider, ChatMessage, StreamOptions, StopReason, StreamResult } from './types';

const OLLAMA_DEFAULT_BASE = 'http://localhost:11434/v1';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

/** Instantiates the correct provider class based on the config. */
export function createProvider(opts: {
	provider: AiProvider;
	model: string;
	apiKey?: string;
	baseUrl?: string | null;
}): AIProvider {
	const { provider, model, apiKey = '', baseUrl } = opts;

	switch (provider) {
		case 'anthropic':
			return new AnthropicProvider({ model, apiKey });

		case 'google':
			return new GoogleProvider({ model, apiKey });

		case 'ollama':
			return new OpenAICompatProvider({
				baseUrl: baseUrl ?? OLLAMA_DEFAULT_BASE,
				model,
				apiKey: apiKey || 'ollama', // Ollama accepts any non-empty string
				// Ollama is a local-model integration: allow loopback/LAN + http.
				// Every other provider stays strictly SSRF-gated (public HTTPS only).
				allowLocalNetwork: true,
			});

		case 'openrouter':
			return new OpenAICompatProvider({
				baseUrl: baseUrl ?? OPENROUTER_BASE,
				model,
				apiKey,
			});

		case 'openai':
		case 'custom':
		default:
			return new OpenAICompatProvider({ baseUrl, model, apiKey });
	}
}

/** Tests connectivity for the given provider config. */
export async function testProviderConnection(opts: {
	provider: AiProvider;
	model: string;
	apiKey?: string;
	baseUrl?: string | null;
}): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
	const { provider, model, apiKey = '', baseUrl } = opts;

	switch (provider) {
		case 'anthropic':
			return testAnthropicConnection({ model, apiKey });

		case 'google':
			return testGoogleConnection({ model, apiKey });

		case 'ollama':
			return testOpenAICompatConnection({
				baseUrl: baseUrl ?? OLLAMA_DEFAULT_BASE,
				model,
				apiKey: apiKey || 'ollama',
				allowLocalNetwork: true,
			});

		case 'openrouter':
			return testOpenAICompatConnection({
				baseUrl: baseUrl ?? OPENROUTER_BASE,
				model,
				apiKey,
			});

		case 'openai':
		case 'custom':
		default:
			return testOpenAICompatConnection({ baseUrl, model, apiKey });
	}
}

/**
 * Tests connectivity for an image-generation provider config.
 *
 * Intentionally does NOT generate a real image (would cost money each click).
 * Instead, hits a cheap auth-protected endpoint that returns 200 if the key
 * is valid: OpenAI's `/v1/models`, Replicate's `/v1/account`. Both calls
 * also implicitly verify network reachability.
 */
export async function testImageProviderConnection(opts: {
	provider: AiProvider;
	apiKey: string;
	baseUrl?: string | null;
}): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
	const { provider, apiKey, baseUrl } = opts;
	const start = Date.now();

	try {
		if (provider === 'replicate') {
			const base = (baseUrl ?? 'https://api.replicate.com/v1').replace(/\/$/, '');
			const res = await aiProviderFetch(
				`${base}/account`,
				{ headers: { Authorization: `Bearer ${apiKey}` } },
				{ timeoutMs: 10_000 }
			);
			if (!res.ok) {
				const body = await res.text().catch(() => '');
				if (res.status === 401) return { ok: false, error: 'Invalid Replicate API token.' };
				return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 120)}` };
			}
			return { ok: true, latencyMs: Date.now() - start };
		}

		if (provider === 'openai') {
			const base = (baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');
			const res = await aiProviderFetch(
				`${base}/models`,
				{ headers: { Authorization: `Bearer ${apiKey}` } },
				{ timeoutMs: 10_000 }
			);
			if (!res.ok) {
				const body = await res.text().catch(() => '');
				if (res.status === 401) return { ok: false, error: 'Invalid OpenAI API key.' };
				return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 120)}` };
			}
			return { ok: true, latencyMs: Date.now() - start };
		}

		return { ok: false, error: `Provider '${provider}' does not support image generation.` };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : 'Connection failed' };
	}
}

const OPENAI_DEFAULT_BASE = 'https://api.openai.com/v1';

/** Providers that expose an OpenAI-style `GET /v1/models` listing. */
const MODEL_LISTABLE: AiProvider[] = ['ollama', 'openrouter', 'openai', 'custom'];

/**
 * Lists the models an OpenAI-compatible endpoint exposes (`GET {base}/models`),
 * so the UI can offer a real model picker instead of free-text. Runs through the
 * SAME SSRF-safe path as the chat call — `allowLocalNetwork` is enabled only for
 * Ollama (loopback/LAN + http); every other provider stays HTTPS/public-IP gated.
 * Anthropic/Google/Replicate don't expose this endpoint and return an error.
 */
export async function listModels(opts: {
	provider: AiProvider;
	apiKey?: string;
	baseUrl?: string | null;
}): Promise<{ models: string[] } | { error: string }> {
	const { provider, apiKey = '', baseUrl } = opts;
	if (!MODEL_LISTABLE.includes(provider)) {
		return { error: `Listing models is not supported for '${provider}'.` };
	}

	const resolved =
		provider === 'ollama'
			? baseUrl || OLLAMA_DEFAULT_BASE
			: provider === 'openrouter'
				? baseUrl || OPENROUTER_BASE
				: provider === 'openai'
					? baseUrl || OPENAI_DEFAULT_BASE
					: baseUrl; // custom: required
	if (!resolved) return { error: 'A base URL is required for this provider.' };
	const base = resolved.replace(/\/$/, '');

	const allowLocalNetwork = provider === 'ollama';
	const key = apiKey || (provider === 'ollama' ? 'ollama' : '');

	try {
		const res = await aiProviderFetch(
			`${base}/models`,
			{ headers: key ? { Authorization: `Bearer ${key}` } : {} },
			{ allowLocalNetwork, timeoutMs: 10_000 }
		);
		if (!res.ok) {
			const body = await res.text().catch(() => '');
			if (res.status === 401) return { error: 'Invalid API key for this endpoint.' };
			return { error: `HTTP ${res.status}: ${body.slice(0, 120)}` };
		}
		const data = (await res.json().catch(() => null)) as {
			data?: Array<{ id?: string }>;
		} | null;
		const models = (data?.data ?? [])
			.map((entry) => entry.id)
			.filter((id): id is string => typeof id === 'string' && id.length > 0)
			.sort((a, b) => a.localeCompare(b));
		if (models.length === 0) return { error: 'The endpoint returned no models.' };
		return { models };
	} catch (err) {
		return { error: err instanceof Error ? err.message : 'Failed to list models.' };
	}
}
