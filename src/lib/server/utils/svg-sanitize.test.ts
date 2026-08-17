import { describe, it, expect } from 'vitest';
import { sanitizeSvg } from './svg-sanitize';

const svg = (inner: string, attrs = ''): Buffer =>
	Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg"${attrs ? ` ${attrs}` : ''}>${inner}</svg>`
	);

describe('sanitizeSvg (shared upload XSS filter, F-03-010)', () => {
	it('keeps benign shapes and gradients intact', () => {
		const out = sanitizeSvg(
			svg(
				'<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="2" height="2" fill="url(#g)"/>'
			)
		).toString('utf-8');
		expect(out).toContain('<rect');
		expect(out).toContain('<linearGradient');
	});

	it('strips <script> elements', () => {
		const out = sanitizeSvg(
			svg('<script>alert(1)</script><rect width="1" height="1"/>')
		).toString('utf-8');
		expect(out).not.toContain('<script');
		expect(out).toContain('<rect');
	});

	it('strips event-handler attributes (onload)', () => {
		const out = sanitizeSvg(svg('<rect width="1" height="1"/>', 'onload="alert(1)"')).toString(
			'utf-8'
		);
		expect(out).not.toContain('onload');
	});

	it('strips BOTH href spellings on <use>/<image> (external-resource loophole)', () => {
		const out = sanitizeSvg(
			svg(
				'<use href="https://evil.example/x.svg#p"/><image xlink:href="https://evil.example/y.png"/>'
			)
		).toString('utf-8');
		expect(out).not.toContain('href');
		expect(out).not.toContain('evil.example');
	});

	it('strips <foreignObject>-smuggled HTML content', () => {
		const out = sanitizeSvg(
			svg('<foreignObject><iframe src="https://evil.example"></iframe></foreignObject>')
		).toString('utf-8');
		expect(out).not.toContain('<iframe');
	});
});
