/**
 * Database errors of the body write path without their query parameters
 * (review 3, finding D).
 *
 * Drizzle puts every parameter of a failed query into the error message
 * (`Failed query: … params: …`). On this path the parameters are the document
 * body: projected JSON, plain text, Yjs state. Neither the logger nor the
 * error tracker removes it (observability/CLAUDE.md), and Hocuspocus prints a
 * failed hook's error with `console.error`. So such an error never leaves this
 * module raw: it is replaced by one that names the operation and keeps only
 * the SQLSTATE or driver code, which retries need.
 */
import { AppError } from '#lib/server/errors.ts';

/** A database failure on the body write path; carries the code, never the query. */
export class BodyDbError extends Error {
	readonly code: string | null;

	constructor(operation: string, code: string | null) {
		super(code ? `${operation} failed (${code})` : `${operation} failed`);
		this.name = 'BodyDbError';
		this.code = code;
	}
}

/** SQLSTATE or driver code of a database error, also when wrapped by Drizzle. */
export function dbErrorCode(err: unknown): string | null {
	if (typeof err !== 'object' || err === null) return null;
	const direct = (err as { code?: unknown }).code;
	if (typeof direct === 'string') return direct;
	const nested = (err as { cause?: { code?: unknown } }).cause?.code;
	return typeof nested === 'string' ? nested : null;
}

/**
 * `err` without anything a failed query could carry. Our own classified errors
 * (`AppError`) and errors already redacted pass through unchanged: their
 * messages are written by us.
 */
export function redactDbError(operation: string, err: unknown): Error {
	if (err instanceof AppError || err instanceof BodyDbError) return err;
	return new BodyDbError(operation, dbErrorCode(err));
}
