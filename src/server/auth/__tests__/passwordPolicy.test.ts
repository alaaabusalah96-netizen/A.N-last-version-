import { describe, it, expect } from 'vitest';
import { MAX_PASSWORD_LENGTH, assertPasswordMaxLength } from '../passwordPolicy.js';

describe('password policy', () => {
  it('accepts a password at exactly the shared maximum', () => {
    expect(() => assertPasswordMaxLength('x'.repeat(MAX_PASSWORD_LENGTH))).not.toThrow();
  });

  it('rejects a password one character over the shared maximum with a clear Arabic message', () => {
    expect(() => assertPasswordMaxLength('x'.repeat(MAX_PASSWORD_LENGTH + 1))).toThrowError(`كلمة السر يجب ألا تزيد عن ${MAX_PASSWORD_LENGTH} حرفاً`);
  });

  it('uses the caller field label in the message', () => {
    expect(() => assertPasswordMaxLength('x'.repeat(MAX_PASSWORD_LENGTH + 1), 'كلمة السر الجديدة')).toThrowError(/كلمة السر الجديدة/);
  });

  it('keeps the shared maximum inside the login limit of 1024 so a created password can always log in', () => {
    expect(MAX_PASSWORD_LENGTH).toBeLessThanOrEqual(1024);
  });
});
