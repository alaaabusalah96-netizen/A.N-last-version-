import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { validateCustodyRequest } from '../custodyRequestValidation.js';

const ok = { employeeUserId: 'u1', registerId: 'r1', amount: '100', purpose: 'شراء مستلزمات' };

describe('custody request form validation uses Arabic app messages, not browser English ones', () => {
  it('returns null for a complete request', () => {
    expect(validateCustodyRequest(ok)).toBeNull();
  });
  it('names the first missing field in Arabic', () => {
    expect(validateCustodyRequest({ ...ok, employeeUserId: '' })).toBe('اختر الموظف المستلم للعهدة');
    expect(validateCustodyRequest({ ...ok, registerId: '' })).toBe('اختر الصندوق / الخزينة التي ستصرف منها العهدة');
    expect(validateCustodyRequest({ ...ok, amount: '' })).toBe('أدخل مبلغ العهدة (أكبر من صفر)');
    expect(validateCustodyRequest({ ...ok, amount: '0' })).toBe('أدخل مبلغ العهدة (أكبر من صفر)');
    expect(validateCustodyRequest({ ...ok, purpose: '  ' })).toBe('اكتب الغرض من العهدة (3 أحرف على الأقل)');
    expect(validateCustodyRequest({ ...ok, purpose: 'ab' })).toBe('اكتب الغرض من العهدة (3 أحرف على الأقل)');
  });
  it('the request form opts out of native English validation and calls the validator', () => {
    const src = fs.readFileSync(path.join(__dirname, '../CashCustodyWorkspace.tsx'), 'utf8');
    expect(src).toMatch(/<form onSubmit=\{handleRequestCustody\}[^>]*noValidate/);
    expect(src).toContain('validateCustodyRequest(');
  });
});
