/**
 * Path containment guard for user-controlled relative paths.
 *
 * Use whenever a user-controlled string is joined to a server-side directory
 * before file I/O. Prevents classic path-traversal attacks via `../`, absolute
 * paths, and sibling-directory escapes (e.g. `/srv/uploads-evil` passing as
 * `/srv/uploads`).
 */
import { resolve, sep } from 'path';

/**
 * Resolves `relPath` against `baseDir` and verifies the result remains
 * inside `baseDir`. Returns `null` if the resolved path would escape the
 * base directory.
 *
 * Notes:
 * - `baseDir` should be an absolute, already-canonicalised directory.
 * - Both forward `../` traversal and absolute-path overrides are blocked.
 * - Sibling directories with a matching prefix are blocked by appending
 *   the path separator before the `startsWith` comparison.
 * - Symlinks are NOT followed; if you need symlink-safe containment use
 *   `fs.realpath` on the result and re-check.
 */
export function safeResolveInside(baseDir: string, relPath: string): string | null {
	const resolved = resolve(baseDir, relPath);
	const baseWithSep = baseDir.endsWith(sep) ? baseDir : baseDir + sep;
	if (resolved !== baseDir && !resolved.startsWith(baseWithSep)) return null;
	return resolved;
}
