/**
 * Shared types for the image-generation pipeline.
 * Kept separate from the text-AI types because image generation has
 * a fundamentally different API shape (no streaming, no messages).
 */

export type ImageAspectRatio = '1:1' | '16:9' | '4:3' | '3:4' | '9:16';
export type ImageQuality = 'standard' | 'high';

export interface ImageGenerationOptions {
	/** Text description of the image to generate. */
	prompt: string;
	/** Target aspect ratio. Each provider maps this to its native size options. */
	aspectRatio?: ImageAspectRatio;
	/** Quality tier. Provider maps this to its native quality levels. */
	quality?: ImageQuality;
	/**
	 * Optional cancellation signal. When aborted the provider fetch is
	 * cancelled and the server stops processing (no further billing).
	 */
	signal?: AbortSignal;
}

export interface ImageGenerationResult {
	/** Base64-encoded image data (PNG). Present when provider returns b64_json. */
	b64?: string;
	/** Temporary URL. Present when provider returns a URL instead of base64. */
	url?: string;
	/** MIME type of the generated image. */
	mimeType: 'image/png' | 'image/webp' | 'image/jpeg';
	/**
	 * Provider-revised version of the prompt (e.g. OpenAI may expand or
	 * safety-adjust the original). Useful for alt text and audit logging.
	 */
	revisedPrompt?: string;
}

/** Common interface for all image-generation providers. */
export interface ImageProvider {
	generate(options: ImageGenerationOptions): Promise<ImageGenerationResult>;
}
