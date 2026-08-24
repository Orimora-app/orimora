/**
 * markdown-it plugin for LaTeX math (MD-2 / MD-3).
 *
 * Why a plugin instead of a DOM normaliser: the normaliser ran on rendered HTML,
 * i.e. *after* markdown-it had already resolved inline escapes. Every LaTeX
 * backslash sequence was silently eaten on the way in — `\begin{matrix} a \\ b`
 * came back as `a \ b`, and the fidelity guard could not see it because it does
 * not compare attributes. A tokenizer rule sees the raw source, so the formula
 * survives verbatim. It also fixes display math containing blank lines, which
 * the paragraph-based normaliser split in two.
 *
 * Deliberately no `markdown-it-katex` dependency: we only need the delimiters
 * parsed, never rendered — rendering is the editor's job.
 */

import type MarkdownIt from 'markdown-it';
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs';
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';

const DOLLAR = 0x24;
const NEWLINE = 0x0a;

/**
 * Inline math is deliberately hard to trigger: no whitespace hugging the
 * delimiters AND at least one LaTeX-ish character. That keeps "5$ und 10$" and
 * "Preis 5$-10$" prose — the round-trip matrix pins both.
 */
export function isLikelyInlineMath(latex: string): boolean {
	return /[\\^_{}]/.test(latex);
}

function mathBlock(
	state: StateBlock,
	startLine: number,
	endLine: number,
	silent: boolean
): boolean {
	const start = (state.bMarks[startLine] ?? 0) + (state.tShift[startLine] ?? 0);
	const max = state.eMarks[startLine] ?? 0;
	if (start + 2 > max) return false;
	if (state.src.charCodeAt(start) !== DOLLAR || state.src.charCodeAt(start + 1) !== DOLLAR) {
		return false;
	}

	const firstRest = state.src.slice(start + 2, max).trim();
	let lastLine = startLine;
	let content: string;

	if (firstRest.endsWith('$$') && firstRest.length >= 2) {
		// Single-line `$$ … $$`.
		content = firstRest.slice(0, -2);
	} else {
		const lines: string[] = [];
		if (firstRest.length > 0) lines.push(firstRest);
		let closed = false;
		let line = startLine + 1;
		for (; line < endLine; line++) {
			const lineStart = (state.bMarks[line] ?? 0) + (state.tShift[line] ?? 0);
			const lineMax = state.eMarks[line] ?? 0;
			if (state.src.slice(lineStart, lineMax).trim() === '$$') {
				closed = true;
				break;
			}
			lines.push(state.src.slice(state.bMarks[line] ?? 0, lineMax));
		}
		// An unterminated `$$` is prose, not a broken formula.
		if (!closed) return false;
		lastLine = line;
		content = lines.join('\n');
	}

	if (silent) return true;
	state.line = lastLine + 1;
	const token = state.push('orimora_math_block', 'div', 0);
	token.block = true;
	token.content = content.trim();
	token.map = [startLine, state.line];
	return true;
}

function mathInline(state: StateInline, silent: boolean): boolean {
	const src = state.src;
	const start = state.pos;
	if (src.charCodeAt(start) !== DOLLAR) return false;

	const after = src.charCodeAt(start + 1);
	if (Number.isNaN(after) || after === DOLLAR) return false;
	if (/\s/.test(src[start + 1] ?? ' ')) return false;

	let end = -1;
	for (let i = start + 2; i < state.posMax; i++) {
		const code = src.charCodeAt(i);
		if (code === NEWLINE) return false;
		if (code !== DOLLAR) continue;
		// `\$` is a literal dollar inside the formula, not the terminator.
		if (src[i - 1] === '\\') continue;
		// The closing delimiter must hug the content, so "5$ und 10$" stays prose.
		if (/\s/.test(src[i - 1] ?? ' ')) continue;
		end = i;
		break;
	}
	if (end < 0) return false;

	const latex = src.slice(start + 1, end);
	if (!isLikelyInlineMath(latex)) return false;

	if (!silent) {
		const token = state.push('orimora_math_inline', 'span', 0);
		token.content = latex;
		token.markup = '$';
	}
	state.pos = end + 1;
	return true;
}

export function orimoraMathPlugin(md: MarkdownIt): void {
	md.block.ruler.before('fence', 'orimora_math_block', mathBlock, {
		alt: ['paragraph', 'reference', 'blockquote', 'list'],
	});
	// Before `escape`, so the rule sees `\{` rather than the resolved `{`.
	md.inline.ruler.before('escape', 'orimora_math_inline', mathInline);

	const esc = md.utils.escapeHtml;
	md.renderer.rules.orimora_math_block = (tokens, idx) =>
		`<div data-type="block-math" data-latex="${esc(tokens[idx]?.content ?? '')}"></div>\n`;
	md.renderer.rules.orimora_math_inline = (tokens, idx) =>
		`<span data-type="inline-math" data-latex="${esc(tokens[idx]?.content ?? '')}"></span>`;
}
