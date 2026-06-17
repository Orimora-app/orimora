/**
 * Escapes HTML, then applies a narrow inline-Markdown subset for revision diff display.
 * Only https links are emitted as anchors. Intended for the signed-in user's own document text.
 */
export function formatDiffSegmentForDisplay(raw: string): string {
	let s = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

	s = s.replace(
		/\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)/g,
		'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
	);

	s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

	s = s.replace(/`([^`]+)`/g, '<code class="diff-inline-code">$1</code>');

	s = s.replace(/(^|[\s(>])_([^_\n]+)_([\s).<]|$)/g, '$1<em>$2</em>$3');

	return s;
}
