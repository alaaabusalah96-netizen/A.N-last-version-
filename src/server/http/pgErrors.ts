import { ConflictError } from './errors.js';

/**
 * Postgres unique violation (SQLSTATE 23505) turned into an answer a person can act on.
 *
 * The generic error handler already answers 409 CONFLICT for 23505, but with no message: the user is told
 * "Conflict" and cannot tell whether the document number collided, the warehouse already has an open count,
 * or the trip number was taken. Callers that know which constraint they are touching use this to say it.
 */
export function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { code?: string }).code === '23505';
}

/**
 * Turn a unique violation into a ConflictError that names what collided, but only when the violation is the
 * one the caller meant. Postgres reports the offending index/constraint in `err.constraint`; a 23505 from any
 * other constraint is a different problem (another unique column, another table) and mapping it to this
 * message would tell the user to retry something that will never succeed.
 */
export function rethrowAsConflict(
  err: unknown,
  messageAr: string,
  expectedConstraints: string | readonly string[]
): never {
  if (!isUniqueViolation(err)) throw err;
  const expected = typeof expectedConstraints === 'string' ? [expectedConstraints] : expectedConstraints;
  const actual = (err as { constraint?: string }).constraint;
  if (!actual || !expected.includes(actual)) throw err;
  throw new ConflictError(messageAr);
}
