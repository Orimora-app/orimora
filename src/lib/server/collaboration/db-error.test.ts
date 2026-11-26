import { describe, it, expect } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { ValidationError } from '#lib/server/errors.ts';
import { BodyDbError, dbErrorCode, redactDbError } from './db-error';

describe('redactDbError', () => {
	it('should keep the code and drop the query and its parameters', () => {
		const pg = Object.assign(new Error('invalid byte sequence'), { code: '22021' });
		const failed = new DrizzleQueryError('update documents set text = $1', ['secret body'], pg);
		expect(failed.message).toContain('secret body');

		const redacted = redactDbError('Body commit', failed);

		expect(redacted).toBeInstanceOf(BodyDbError);
		expect(redacted.message).toBe('Body commit failed (22021)');
		expect((redacted as BodyDbError).code).toBe('22021');
		expect(redacted.cause).toBeUndefined();
		expect(JSON.stringify(redacted)).not.toContain('secret');
	});

	it('should pass our own classified and already redacted errors through', () => {
		const ours = new ValidationError('Document body exceeds the limit');
		const redacted = new BodyDbError('Body commit', '40P01');

		expect(redactDbError('x', ours)).toBe(ours);
		expect(redactDbError('x', redacted)).toBe(redacted);
	});

	it('should name the operation when there is no code', () => {
		expect(redactDbError('History capture', new Error('boom params: text')).message).toBe(
			'History capture failed'
		);
	});
});

describe('dbErrorCode', () => {
	it.each([
		['a direct code', { code: '40P01' }, '40P01'],
		['a code wrapped by Drizzle', { cause: { code: 'ECONNRESET' } }, 'ECONNRESET'],
		['no code', new Error('x'), null],
		['not an object', 'boom', null],
	])('should read %s', (_label, err, expected) => {
		expect(dbErrorCode(err)).toBe(expected);
	});
});
