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

export function rethrowAsConflict(err: unknown, messageAr: string): never {
  if (isUniqueViolation(err)) throw new ConflictError(messageAr);
  throw err;
}
