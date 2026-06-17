import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMock = vi.hoisted(() => vi.fn());
const getSignedUrlMock = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-s3', () => ({
	S3Client: class {
		send = sendMock;
	},
	PutObjectCommand: class {
		constructor(public input: unknown) {}
	},
	DeleteObjectCommand: class {
		constructor(public input: unknown) {}
	},
	HeadObjectCommand: class {
		constructor(public input: unknown) {}
	},
	GetObjectCommand: class {
		constructor(public input: unknown) {}
	},
	ListObjectsV2Command: class {
		constructor(public input: unknown) {}
	},
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: getSignedUrlMock }));

import { S3Storage } from './s3';

/** Args of a mock's first call — throws (rather than indexing undefined) if it was never called. */
function firstCallArgs(mock: { mock: { calls: unknown[][] } }): unknown[] {
	const call = mock.mock.calls[0];
	if (!call) throw new Error('expected the mock to have been called at least once');
	return call;
}

describe('S3Storage', () => {
	beforeEach(() => {
		sendMock.mockReset();
		getSignedUrlMock.mockReset();
	});

	it('put sends a PutObjectCommand with the key, body and content-type', async () => {
		sendMock.mockResolvedValue({});
		await new S3Storage().put('attachments/t/f.png', Buffer.from('x'), {
			contentType: 'image/png',
		});
		expect(sendMock).toHaveBeenCalledTimes(1);
		const cmd = firstCallArgs(sendMock)[0] as { input: Record<string, unknown> };
		expect(cmd.input).toMatchObject({ Key: 'attachments/t/f.png', ContentType: 'image/png' });
	});

	it('put rejects a traversal key without calling S3 (T2)', async () => {
		await expect(
			new S3Storage().put('../evil', Buffer.from('x'), { contentType: 'image/png' })
		).rejects.toThrow(/unsafe key/);
		expect(sendMock).not.toHaveBeenCalled();
	});

	it('delete is best-effort — a transient failure does not throw', async () => {
		sendMock.mockRejectedValue(new Error('network'));
		await expect(new S3Storage().delete('attachments/t/f.png')).resolves.toBeUndefined();
	});

	it('delete skips an unsafe key (no S3 call, no throw)', async () => {
		await new S3Storage().delete('../evil');
		expect(sendMock).not.toHaveBeenCalled();
	});

	it('exists returns true on HeadObject success, false on error', async () => {
		const s = new S3Storage();
		sendMock.mockResolvedValueOnce({});
		expect(await s.exists('a/b')).toBe(true);
		sendMock.mockRejectedValueOnce(new Error('not found'));
		expect(await s.exists('a/b')).toBe(false);
	});

	it('publicUrl returns the app-relative path (matches the local backend)', () => {
		expect(new S3Storage().publicUrl('attachments/t/f.png')).toBe(
			'/uploads/attachments/t/f.png'
		);
	});

	it('presignedGetUrl signs with the TTL and pins the response headers', async () => {
		getSignedUrlMock.mockResolvedValue('https://bucket.example/signed');
		const url = await new S3Storage().presignedGetUrl('logos/x.svg', 300, {
			contentType: 'image/svg+xml',
			disposition: 'attachment',
		});
		expect(url).toBe('https://bucket.example/signed');
		const cmd = firstCallArgs(getSignedUrlMock)[1] as { input: Record<string, unknown> };
		expect(cmd.input).toMatchObject({
			ResponseContentDisposition: 'attachment',
			ResponseContentType: 'image/svg+xml',
		});
		expect(firstCallArgs(getSignedUrlMock)[2]).toMatchObject({ expiresIn: 300 });
	});

	it('presignedGetUrl rejects a traversal key (T2)', async () => {
		await expect(new S3Storage().presignedGetUrl('../evil', 300)).rejects.toThrow(/unsafe key/);
	});

	it('list paginates and returns every key', async () => {
		sendMock
			.mockResolvedValueOnce({
				Contents: [{ Key: 'a/1' }, { Key: 'a/2' }],
				IsTruncated: true,
				NextContinuationToken: 'tok',
			})
			.mockResolvedValueOnce({ Contents: [{ Key: 'a/3' }], IsTruncated: false });
		const keys = await new S3Storage().list('a/');
		expect(keys).toEqual(['a/1', 'a/2', 'a/3']);
		expect(sendMock).toHaveBeenCalledTimes(2);
	});

	it('get reads the object body into a Buffer', async () => {
		sendMock.mockResolvedValue({
			Body: { transformToByteArray: async () => new Uint8Array([104, 105]) },
		});
		expect((await new S3Storage().get('a/1')).toString()).toBe('hi');
	});

	it('get rejects a traversal key (T2)', async () => {
		await expect(new S3Storage().get('../evil')).rejects.toThrow(/unsafe key/);
	});

	it('stat returns lastModified + size from HeadObject, null on error', async () => {
		const when = new Date('2026-01-01T00:00:00Z');
		sendMock.mockResolvedValueOnce({ LastModified: when, ContentLength: 42 });
		expect(await new S3Storage().stat('a/b')).toEqual({ lastModified: when, size: 42 });
		sendMock.mockRejectedValueOnce(new Error('not found'));
		expect(await new S3Storage().stat('a/b')).toBeNull();
	});
});
