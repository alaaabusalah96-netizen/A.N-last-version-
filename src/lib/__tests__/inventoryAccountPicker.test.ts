import { describe, it, expect } from 'vitest';
import { usableAccounts } from '../accountRules.js';

const acc = (id: string, code: string, nameAr: string) => ({ id, code, nameAr, isActive: true, isPostable: true, accountType: 'asset' });

describe('inventory account picker', () => {
  it('hides cash, bank and customer accounts and keeps real inventory accounts', () => {
    const list = [acc('c', '1100', 'النقدية وما في حكمها'), acc('b', '1110', 'البنك الأهلي'), acc('r', '1200', 'العملاء'), acc('i', '1400', 'المخزون'), acc('g', '1450', 'مخزون البضاعة')];
    expect(usableAccounts(list, 'inventory_account_id').map((a) => a.id)).toEqual(['i', 'g']);
  });
});
