import { describe, it, expect } from 'vitest';
import { CollabAuthRejection } from './hocuspocus';

/**
 * Behaviour test for the tagged error class used to differentiate
 * routine WebSocket auth-rejects from unexpected faults inside the
 * Hocuspocus `onAuthenticate` handler.
 *
 * The handler itself is bound inside a closure (not directly exported)
 * and exercised end-to-end via the existing upgrade-tests + integration
 * runs. Here we lock in the contract that the discriminator relies on:
 *
 *   - the class is exported (so external consumers / tests can match it)
 *   - `instanceof Error` holds (so generic Error-handling stays valid)
 *   - `instanceof CollabAuthRejection` is what the catch block branches on
 *   - the constructor reason becomes `Error.message` (Hocuspocus emits it)
 *   - `name` is set so log-grepping by name works without false positives
 */
describe('CollabAuthRejection', () => {
	it('is an Error subclass', () => {
		const err = new CollabAuthRejection('No session cookie');
		expect(err).toBeInstanceOf(Error);
		expect(err).toBeInstanceOf(CollabAuthRejection);
	});

	it('preserves the rejection reason as the message', () => {
		const err = new CollabAuthRejection('Invalid or expired session');
		expect(err.message).toBe('Invalid or expired session');
	});

	it('exposes a stable, distinguishable name', () => {
		const err = new CollabAuthRejection('User has no team');
		expect(err.name).toBe('CollabAuthRejection');
	});

	it('does not match plain Error via the discriminator', () => {
		const plain = new Error('No session cookie');
		expect(plain).not.toBeInstanceOf(CollabAuthRejection);
	});

	it('discriminator narrows in a try/catch chain (callsite simulation)', () => {
		// Simulates the structure of the catch block in `onAuthenticate`:
		// expected rejections re-throw silently, unexpected ones get logged.
		function classify(err: unknown): 'expected' | 'unexpected' {
			if (err instanceof CollabAuthRejection) return 'expected';
			return 'unexpected';
		}
		expect(classify(new CollabAuthRejection('No session cookie'))).toBe('expected');
		expect(classify(new Error('DB connection refused'))).toBe('unexpected');
		expect(classify('some non-Error throw')).toBe('unexpected');
		expect(classify(undefined)).toBe('unexpected');
	});
});
