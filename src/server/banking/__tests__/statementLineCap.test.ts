import { describe, it, expect } from 'vitest';
import { BankReconcileService } from '../bankReconcileService.js';
import { ValidationError } from '../../http/errors.js';

describe('bank statement lines array cap', () => {
  it('refuses more than 500 lines before touching the database', async () => {
    const svc: any = new (BankReconcileService as any)();
    const lines = Array.from({ length: 501 }, () => ({}));
    const p = svc.addStatementLines('c1', '00000000-0000-4000-8000-000000000000', lines);
    await expect(p).rejects.toBeInstanceOf(ValidationError);
    await expect(svc.addStatementLines('c1', '00000000-0000-4000-8000-000000000000', lines)).rejects.toThrow(/500/);
  });
});
