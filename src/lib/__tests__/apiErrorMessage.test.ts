import { describe, it, expect } from 'vitest';
import { apiErrorMessage } from '../apiErrorMessage.js';

const ARABIC = /[\u0600-\u06FF]/;

describe('apiErrorMessage — the screen never shows a bare English 500', () => {
  it('a 500 INTERNAL body becomes an Arabic message that says nothing was created', () => {
    const msg = apiErrorMessage(500, { code: 'INTERNAL', error: 'Internal Server Error' }, { action: 'إنشاء الشركة' });
    expect(ARABIC.test(msg)).toBe(true);
    expect(msg).not.toContain('Internal Server Error');
    expect(msg).toContain('إنشاء الشركة');
  });

  it('the request id travels with the message so support can trace it', () => {
    const msg = apiErrorMessage(500, { code: 'INTERNAL' }, { action: 'إنشاء الشركة', requestId: 'c25b4559-ff4b-43e8-9b0e-4904abbcdc35' });
    expect(msg).toContain('c25b4559-ff4b-43e8-9b0e-4904abbcdc35');
  });

  it('an Arabic server message is passed through unchanged', () => {
    const arabic = 'رمز الشركة مستخدم بالفعل';
    expect(apiErrorMessage(409, { message: arabic, code: 'CONFLICT' }, { action: 'إنشاء الشركة' })).toBe(arabic);
  });

  it('an English client message is replaced by an Arabic one, never shown raw', () => {
    const msg = apiErrorMessage(400, { message: 'Company code is required', code: 'VALIDATION' }, { action: 'إنشاء الشركة' });
    expect(ARABIC.test(msg)).toBe(true);
    expect(msg).not.toContain('Company code is required');
  });
});
