/**
 * Client for the E7 API-key ownership-transfer mutation endpoints. One place owns
 * the URLs + the `{ ok, data, error }` envelope handling so the UI components stay
 * DRY. Each call returns the `data` payload or throws an `Error` with the server
 * message. The pending-transfer LISTS come from the page `load` (re-fetched via
 * `invalidateAll` after a mutation), so there is no client list wrapper here.
 */
async function unwrap<T>(res: Response, fallback: string): Promise<T> {
	const json = (await res.json().catch(() => ({}))) as { ok?: boolean; data?: T; error?: string };
	if (!res.ok || !json.ok) throw new Error(json.error ?? fallback);
	return json.data as T;
}

async function post<T>(url: string, body: unknown, fallback: string): Promise<T> {
	const res = await fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	return unwrap<T>(res, fallback);
}

export function initiateTransfer(
	keyId: string,
	toUserId: string
): Promise<{ id: string; status: string }> {
	return post('/api/apiKeys.transferOwnership.initiate', { keyId, toUserId }, 'Transfer failed');
}

export function acceptTransfer(
	transferId: string,
	rotateToken: boolean
): Promise<{ id: string; status: string; token?: string }> {
	return post(
		'/api/apiKeys.transferOwnership.accept',
		{ transferId, rotateToken },
		'Transfer failed'
	);
}

export function cancelTransfer(transferId: string): Promise<{ id: string; status: string }> {
	return post('/api/apiKeys.transferOwnership.cancel', { transferId }, 'Transfer failed');
}
