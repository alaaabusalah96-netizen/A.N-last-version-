/**
 * Custom application errors for centralized error handling
 */

export class AppError extends Error {
  public internalDetail?: string;

  constructor(
    public statusCode: number,
    public message: string,
    public code: string,
    internalDetail?: string
  ) {
    super(message);
    this.name = 'AppError';
    this.internalDetail = internalDetail;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InvalidCredentialsError extends AppError {
  constructor(message = 'Invalid username or password') {
    super(401, message, 'INVALID_CREDENTIALS');
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict') {
    super(409, message, 'CONFLICT');
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, message, 'NOT_FOUND');
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed') {
    super(400, message, 'VALIDATION_ERROR');
  }
}

export class CorsOriginError extends AppError {
  constructor(message = 'CORS origin not allowed') {
    super(403, message, 'CORS_FORBIDDEN');
  }
}

export class AuditUnavailableError extends AppError {
  constructor(internalDetail?: string) {
    super(503, 'Audit service unavailable', 'AUDIT_UNAVAILABLE', internalDetail);
  }
}

/** The permission store itself could not be read (pool exhaustion, statement timeout, connection reset).
 *  This is an infrastructure fault, never a verdict about the caller: answering it as a permission denial
 *  tells the user they lack access when they do not, and hides the real fault from monitoring. */
export class RbacUnavailableError extends AppError {
  constructor(internalDetail?: string) {
    super(503, 'Permission store unavailable', 'RBAC_UNAVAILABLE', internalDetail);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, message, 'UNAUTHORIZED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(403, message, 'FORBIDDEN');
  }
}

/**
 * Separation of duties refusal: a forbidden action (403) with its own stable code, so every screen can
 * show the Arabic reason and a test can tell it apart from a plain permission refusal. It stays a
 * ForbiddenError so existing callers and specs that catch ForbiddenError keep working.
 */
export class SeparationOfDutiesError extends ForbiddenError {
  constructor(message = 'فصل المهام: لا يمكن تنفيذ هذا الإجراء على مستند أنشأته بنفسك') {
    super(message);
    this.code = 'SEPARATION_OF_DUTIES';
  }
}
