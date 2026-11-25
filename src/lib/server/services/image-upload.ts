import { extname } from 'node:path';
import { logger } from '#lib/server/logger.ts';
import { verifyImageMagicBytes } from '#lib/server/utils/image-magic-bytes.ts';
import { ValidationError } from '#lib/server/errors.ts';

/**
 * Client-correctable image-upload validation failure, carrying the HTTP status
 * the route should return. A {@link ValidationError} in the shared taxonomy
 * (M-1) — the routes catch it directly and use its precise `httpStatus`; the
 * `kind` makes it classifiable at the generic boundary too. Mirrors
 * `AttachmentValidationError` in `attachments.ts`; shared by the avatar and
 * team-logo services.
 */
export class ImageUploadError extends ValidationError {
	constructor(
		readonly httpStatus: number,
		message: string
	) {
		super(message);
	}
}

export interface ImageValidationSpec {
	/** Maximum byte length. */
	maxBytes: number;
	/** Allowed MIME types. */
	allowedMime: ReadonlySet<string>;
	/** Lowercased file-extension → MIME fallback when the declared MIME is missing/disallowed. */
	extToMime: Record<string, string>;
	/** Short label for log context, e.g. `Avatar` / `Logo`. */
	kind: string;
}

/**
 * Shared validation for image uploads (avatar / team logo): size cap, MIME
 * allow-list (declared MIME, falling back to the filename extension), and
 * magic-byte verification — the declared MIME and the extension are both
 * client-controlled, so the actual bytes are re-checked (F-03-022). Throws
 * `ImageUploadError` on any failure; returns the resolved MIME + extension.
 *
 * Does NOT sanitise SVGs — that is the caller's concern (only logos accept SVG,
 * and DOMPurify runs there after this check).
 */
export async function validateImageUpload(
	bytes: Buffer,
	declaredMime: string | undefined,
	originalName: string,
	spec: ImageValidationSpec,
	logContext: Record<string, unknown> = {}
): Promise<{ mimeType: string; ext: string }> {
	if (bytes.length === 0) throw new ImageUploadError(400, 'File is empty');
	if (bytes.length > spec.maxBytes) {
		throw new ImageUploadError(
			413,
			`File exceeds ${Math.round(spec.maxBytes / (1024 * 1024))} MB limit`
		);
	}

	let mimeType = declaredMime && spec.allowedMime.has(declaredMime) ? declaredMime : '';
	if (!mimeType) {
		const ext = extname(originalName).toLowerCase();
		mimeType = spec.extToMime[ext] ?? '';
	}
	if (!spec.allowedMime.has(mimeType)) {
		throw new ImageUploadError(
			415,
			`Unsupported type: ${declaredMime || extname(originalName) || '(empty)'}`
		);
	}

	const magic = await verifyImageMagicBytes(bytes, mimeType);
	if (!magic.ok) {
		logger.warn(`${spec.kind} upload failed magic-bytes check`, {
			...logContext,
			claimedMime: mimeType,
			detectedMime: 'detectedMime' in magic ? magic.detectedMime : undefined,
			reason: magic.reason,
		});
		throw new ImageUploadError(415, `File contents do not match declared type ${mimeType}.`);
	}

	const ext = extname(originalName) || `.${mimeType.split('/')[1]}`;
	return { mimeType, ext };
}
