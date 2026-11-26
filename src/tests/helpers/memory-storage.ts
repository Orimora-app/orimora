/** An in-memory `localStorage` for tests, with the key enumeration Storage has. */
export function memoryStorage(): Pick<
	Storage,
	'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'
> {
	const data = new Map<string, string>();
	return {
		getItem: (k) => data.get(k) ?? null,
		setItem: (k, v) => void data.set(k, String(v)),
		removeItem: (k) => void data.delete(k),
		key: (i) => [...data.keys()][i] ?? null,
		get length() {
			return data.size;
		},
	};
}
