/**
 * Gate test for the dependency audit check. Verifies the pure parts so the
 * exception list cannot silently turn into a blanket ignore: an advisory
 * without an exception blocks, an excepted one passes only until its expiry,
 * and exceptions that are malformed or no longer needed are reported.
 */
import { describe, it, expect } from 'vitest';
import { parseAuditOutput, evaluate } from '../../scripts/check-audit.mjs';

const TODAY = '2026-11-19';

function advisoryLine(
	ghsa: string,
	moduleName: string,
	severity: string,
	path: string = moduleName
): string {
	return JSON.stringify({
		type: 'auditAdvisory',
		data: {
			resolution: { path },
			advisory: {
				id: 1,
				github_advisory_id: ghsa,
				module_name: moduleName,
				severity,
				title: `${moduleName} issue`,
			},
		},
	});
}

function exception(expires: string, reason: string = 'not reachable') {
	return { module: 'pkg', reason, expires };
}

describe('dependency audit gate', () => {
	it('should collapse repeated advisories into one record with all paths', () => {
		const output = [
			advisoryLine('GHSA-aaaa', 'pkg', 'high', 'a>pkg'),
			advisoryLine('GHSA-aaaa', 'pkg', 'high', 'b>pkg'),
			'not json',
			JSON.stringify({ type: 'auditSummary', data: {} }),
		].join('\n');

		const advisories = parseAuditOutput(output);

		expect(advisories.size).toBe(1);
		expect([...(advisories.get('GHSA-aaaa')?.paths ?? [])]).toEqual(['a>pkg', 'b>pkg']);
	});

	it('should block a moderate+ advisory that has no exception', () => {
		const advisories = parseAuditOutput(advisoryLine('GHSA-aaaa', 'pkg', 'moderate'));

		const result = evaluate(advisories, {}, TODAY);

		expect(result.findings.map((a) => a.id)).toEqual(['GHSA-aaaa']);
	});

	it('should ignore advisories below moderate', () => {
		const advisories = parseAuditOutput(advisoryLine('GHSA-aaaa', 'pkg', 'low'));

		const result = evaluate(advisories, {}, TODAY);

		expect(result.findings).toEqual([]);
	});

	it('should pass an excepted advisory until its expiry date', () => {
		const advisories = parseAuditOutput(advisoryLine('GHSA-aaaa', 'pkg', 'high'));

		const valid = evaluate(advisories, { 'GHSA-aaaa': exception(TODAY) }, TODAY);
		const expired = evaluate(advisories, { 'GHSA-aaaa': exception('2026-11-18') }, TODAY);

		expect(valid).toMatchObject({ findings: [], expired: [], excepted: 1 });
		expect(expired.expired.map((a) => a.id)).toEqual(['GHSA-aaaa']);
	});

	it('should treat an exception without reason or expiry as no exception', () => {
		const advisories = parseAuditOutput(advisoryLine('GHSA-aaaa', 'pkg', 'high'));

		const noReason = evaluate(advisories, { 'GHSA-aaaa': exception(TODAY, '') }, TODAY);
		const noDate = evaluate(advisories, { 'GHSA-aaaa': exception('soon') }, TODAY);

		expect(noReason.invalid).toEqual(['GHSA-aaaa']);
		expect(noReason.findings.map((a) => a.id)).toEqual(['GHSA-aaaa']);
		expect(noDate.invalid).toEqual(['GHSA-aaaa']);
	});

	it('should report an exception that no longer matches any advisory', () => {
		const result = evaluate(new Map(), { 'GHSA-gone': exception('2027-01-01') }, TODAY);

		expect(result.unused).toEqual(['GHSA-gone']);
	});
});
