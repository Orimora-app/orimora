import { describe, it, expect } from 'vitest';
import { validateImageUpload, ImageUploadError, type ImageValidationSpec } from './image-upload';

// Minimal valid 1×1 transparent PNG — passes the magic-byte check.
const PNG_1x1 = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
	'base64'
);

const SPEC: ImageValidationSpec = {
	maxBytes: 2 * 1024 * 1024,
	allowedMime: new Set(['image/png', 'image/jpeg']),
	extToMime: { '.png': 'image/png', '.jpg': 'image/jpeg' },
	kind: 'Test',
};

describe('validateImageUpload', () => {
	it('accepts a valid PNG and resolves mime + ext from the declared type', async () => {
		const r = await validateImageUpload(PNG_1x1, 'image/png', 'logo.png', SPEC);
		expect(r.mimeType).toBe('image/png');
		expect(r.ext).toBe('.png');
	});

	it('falls back to the extension when the declared MIME is missing or disallowed', async () => {
		expect((await validateImageUpload(PNG_1x1, undefined, 'logo.png', SPEC)).mimeType).toBe(
			'image/png'
		);
		expect((await validateImageUpload(PNG_1x1, 'image/tiff', 'logo.png', SPEC)).mimeType).toBe(
			'image/png'
		);
	});

	it('rejects empty bytes with 400', async () => {
		await expect(
			validateImageUpload(Buffer.alloc(0), 'image/png', 'x.png', SPEC)
		).rejects.toMatchObject({ httpStatus: 400 });
	});

	it('rejects oversized bytes with 413', async () => {
		const big = Buffer.alloc(SPEC.maxBytes + 1);
		await expect(validateImageUpload(big, 'image/png', 'x.png', SPEC)).rejects.toMatchObject({
			httpStatus: 413,
		});
	});

	it('rejects an unsupported type with 415', async () => {
		await expect(
			validateImageUpload(PNG_1x1, 'image/tiff', 'x.tiff', SPEC)
		).rejects.toMatchObject({ httpStatus: 415 });
	});

	it('rejects bytes that do not match the declared MIME (magic mismatch) with 415', async () => {
		await expect(
			validateImageUpload(
				Buffer.from('this is definitely not a PNG'),
				'image/png',
				'x.png',
				SPEC
			)
		).rejects.toMatchObject({ httpStatus: 415 });
	});

	it('throws ImageUploadError instances', async () => {
		await expect(
			validateImageUpload(Buffer.alloc(0), 'image/png', 'x.png', SPEC)
		).rejects.toBeInstanceOf(ImageUploadError);
	});
});
