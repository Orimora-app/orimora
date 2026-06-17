let cssPromise: Promise<unknown> | null = null;

/**
 * F-07-008: lazily loads KaTeX's stylesheet, and only once math actually appears
 * in the editor. The previous static `import 'katex/dist/katex.min.css'` pulled
 * the ~270 KB stylesheet onto the critical path at every editor mount — even for
 * the vast majority of documents that contain no math at all. The module cache
 * makes repeat calls free, so callers can invoke this freely.
 */
export function ensureKatexCss(): Promise<unknown> {
	return (cssPromise ??= import('katex/dist/katex.min.css'));
}
