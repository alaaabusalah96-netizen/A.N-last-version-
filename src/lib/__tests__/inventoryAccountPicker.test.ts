import { describe, it, expect } from 'vitest';
import { usableAccounts } from '../accountRules.js';

const acc = (id: string, code: string, nameAr: string) => ({ id, code, nameAr, isActive: true, isPostable: true, accountType: 'asset' });

describe('inventory account picker', () => {
  it('hides cash, bank and customer accounts and keeps real inventory accounts', () => {
    const list = [acc('c', '1100', 'النقدية وما في حكمها'), acc('b', '1110', 'البنك الأهلي'), acc('r', '1200', 'العملاء'), acc('i', '1400', 'المخزون'), acc('g', '1450', 'مخزون البضاعة')];
    expect(usableAccounts(list, 'inventory_account_id').map((a) => a.id)).toEqual(['i', 'g']);
  });

  it('cost of goods picker hides stock adjustment and general expense accounts, keeps a real COGS account', () => {
    const e = (id: string, code: string, nameAr: string) => ({ ...acc(id, code, nameAr), accountType: 'expense' });
    const list = [e('g', '5100', 'المصروفات العمومية والإدارية'), e('a', '5210', 'فروق الجرد وتسويات المخزون'), e('k', '5000', 'تكلفة البضاعة المباعة')];
    expect(usableAccounts(list, 'cogs_account_id').map((x) => x.id)).toEqual(['k']);
  });

  it('a catalog rule object (the goods-receipt mapping form) gets the same exclusions as the field name', () => {
    const list = [acc('c', '1100', 'النقدية وما في حكمها'), acc('r', '1200', 'العملاء'), acc('t', 'TSA-CASH', 'نقدية اختبار'), acc('i', '1400', 'المخزون')];
    const catalogRule = { field: 'inventory_account_id', labelAr: 'حساب المخزون', allowedTypes: ['asset'], requirePostable: true };
    expect(usableAccounts(list, catalogRule).map((a) => a.id)).toEqual(['i']);
  });
});
