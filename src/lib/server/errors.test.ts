import { describe, it, expect } from 'vitest';
import { AppError, InfrastructureError, DomainError, AuthzError, ValidationError } from './errors';

describe('error taxonomy (M-1)', () => {
	it('classifies InfrastructureError as retryable infrastructure with a subsystem', () => {
		const cause = new Error('ECONNREFUSED');
		const err = new InfrastructureError('db', { cause });

		expect(err).toBeInstanceOf(AppError);
		expect(err).toBeInstanceOf(Error);
		expect(err.kind).toBe('infrastructure');
		expect(err.retryable).toBe(true);
		expect(err.subsystem).toBe('db');
		expect(err.name).toBe('InfrastructureError');
		expect(err.cause).toBe(cause);
		expect(err.message).toBe('db unavailable');
	});

	it('accepts a custom InfrastructureError message', () => {
		const err = new InfrastructureError('redis', { message: 'redis pool exhausted' });
		expect(err.message).toBe('redis pool exhausted');
		expect(err.subsystem).toBe('redis');
		expect(err.kind).toBe('infrastructure');
	});

	it('classifies DomainError as a non-retryable domain error', () => {
		const err = new DomainError('quota exceeded');
		expect(err).toBeInstanceOf(AppError);
		expect(err.kind).toBe('domain');
		expect(err.retryable).toBe(false);
		expect(err.name).toBe('DomainError');
		expect(err.message).toBe('quota exceeded');
	});

	it('classifies AuthzError as a non-retryable authz error', () => {
		const err = new AuthzError('forbidden');
		expect(err).toBeInstanceOf(AppError);
		expect(err.kind).toBe('authz');
		expect(err.retryable).toBe(false);
		expect(err.name).toBe('AuthzError');
	});

	it('classifies ValidationError as a non-retryable validation error', () => {
		const err = new ValidationError('invalid');
		expect(err).toBeInstanceOf(AppError);
		expect(err.kind).toBe('validation');
		expect(err.retryable).toBe(false);
		expect(err.name).toBe('ValidationError');
	});

	it('preserves the cause chain on subclasses', () => {
		const root = new Error('root');
		const err = new DomainError('wrapped', { cause: root });
		expect(err.cause).toBe(root);
	});

	it('subclasses extending a base inherit its kind/retryable (rehoming pattern)', () => {
		class QuotaExceededError extends DomainError {}
		const err = new QuotaExceededError('over limit');
		expect(err).toBeInstanceOf(AppError);
		expect(err).toBeInstanceOf(DomainError);
		expect(err.kind).toBe('domain');
		expect(err.retryable).toBe(false);
		// new.target keeps the most-derived name.
		expect(err.name).toBe('QuotaExceededError');
	});
});
