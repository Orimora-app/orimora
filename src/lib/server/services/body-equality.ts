/**
 * Whether two document bodies (ProseMirror JSON) are the same document.
 *
 * The same body comes in different shapes: jsonb returns keys sorted, the
 * editor keeps insertion order, and the projection from Yjs carries `null`
 * attributes and empty containers the editor leaves out. None of that is a
 * change, so it must not bump a revision or fire side effects. The
 * normalisation matches `normalize` in `scripts/collab-divergence-report.mjs`.
 */

/** JSON with object keys sorted at every level, for order-independent comparison. */
export function stableStringify(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
	const obj = value as Record<string, unknown>;
	const body = Object.keys(obj)
		.sort()
		.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
		.join(',');
	return `{${body}}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Drops `null`/`undefined` values and empty arrays and objects, at every level. */
function normalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(normalize);
	if (!isPlainObject(value)) return value;
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(value)) {
		const v = normalize(value[key]);
		if (v === null || v === undefined) continue;
		if (Array.isArray(v) && v.length === 0) continue;
		if (isPlainObject(v) && Object.keys(v).length === 0) continue;
		out[key] = v;
	}
	return out;
}

/**
 * True for "no document": nothing stored, a doc without blocks, or the single
 * empty paragraph an editor shows for a new document. Expects normalised input.
 */
function isEmptyBody(normalized: unknown): boolean {
	if (normalized === null || normalized === undefined) return true;
	if (!isPlainObject(normalized) || normalized.type !== 'doc') return false;
	const content = normalized.content;
	if (content === undefined) return Object.keys(normalized).length === 1;
	if (!Array.isArray(content) || content.length !== 1) return false;
	const only = content[0];
	return isPlainObject(only) && only.type === 'paragraph' && Object.keys(only).length === 1;
}

/** Whether `a` and `b` are the same document, ignoring shape differences. */
export function bodiesEqual(a: unknown, b: unknown): boolean {
	const na = normalize(a);
	const nb = normalize(b);
	if (isEmptyBody(na) || isEmptyBody(nb)) return isEmptyBody(na) && isEmptyBody(nb);
	return stableStringify(na) === stableStringify(nb);
}
