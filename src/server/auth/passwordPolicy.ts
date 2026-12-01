import { ValidationError } from '../http/errors.js';

// One shared maximum for every place that sets a password, so a password that can be created can always
// log in (authService.login refuses passwords longer than 1024, so creation must never accept more than this).
export const MAX_PASSWORD_LENGTH = 128;

export function assertPasswordMaxLength(password: string, fieldLabel = 'كلمة السر'): void {
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new ValidationError(`${fieldLabel} يجب ألا تزيد عن ${MAX_PASSWORD_LENGTH} حرفاً`);
  }
}
