import { describe, it, expect } from 'vitest';
import { sep } from 'path';
import { safeResolveInside } from './path-containment';

const BASE = sep === '/' ? '/srv/uploads' : 'C:\\srv\\uploads';
const join = (...parts: string[]) => parts.join(sep);

describe('safeResolveInside', () => {
	it('accepts a simple relative path', () => {
		expect(safeResolveInside(BASE, 'foo/bar.png')).toBe(join(BASE, 'foo', 'bar.png'));
	});

	it('accepts a leading ./ relative path', () => {
		expect(safeResolveInside(BASE, './foo/bar')).toBe(join(BASE, 'foo', 'bar'));
	});

	it('accepts the bare base directory', () => {
		expect(safeResolveInside(BASE, '.')).toBe(BASE);
	});

	it('rejects a single ../ escape', () => {
		expect(safeResolveInside(BASE, '../etc/passwd')).toBeNull();
	});

	it('rejects deep ../../ escape', () => {
		expect(safeResolveInside(BASE, '../../etc/passwd')).toBeNull();
	});

	it('rejects an absolute path override', () => {
		const abs = sep === '/' ? '/etc/passwd' : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
		expect(safeResolveInside(BASE, abs)).toBeNull();
	});

	it('rejects sibling directory with shared prefix', () => {
		expect(safeResolveInside(BASE, '../uploads-evil/secret.txt')).toBeNull();
	});

	it('rejects path that resolves exactly to a sibling', () => {
		expect(safeResolveInside(BASE, '../uploads-evil')).toBeNull();
	});

	it('rejects /proc/self/environ relative-traversal payload', () => {
		expect(safeResolveInside(BASE, '../../../proc/self/environ')).toBeNull();
	});

	it('accepts paths with internal dots that do not escape', () => {
		expect(safeResolveInside(BASE, 'foo/.hidden/bar')).toBe(
			join(BASE, 'foo', '.hidden', 'bar')
		);
	});

	it('handles base directory with trailing separator', () => {
		const baseWithSep = BASE + sep;
		expect(safeResolveInside(baseWithSep, 'foo')).toBe(join(BASE, 'foo'));
		expect(safeResolveInside(baseWithSep, '../etc')).toBeNull();
	});
});
