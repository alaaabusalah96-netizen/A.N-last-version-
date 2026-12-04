import type { AdjustmentDirection, AdjustmentPartyType } from './adjustmentNoteGuards.js';

export interface AdjustmentAccounts {
  receivable: string;
  payable: string;
  revenue: string;
  salesReturns: string;
  outputVat: string;
  inputVat: string;
  purchaseCost: string;
}

export interface AdjustmentJournalLine {
  accountId: string;
  debit: number;
  credit: number;
  lineMemo: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Journal lines for a posted adjustment note. A value-adjusting note never moves stock.
 * Supplier-side decreases reduce purchase cost (EAS 2 / IAS 2 par 11), they are not other income.
 * The line layout is accounting practice, not a standard text.
 */
export function buildAdjustmentJournalLines(p: {
  direction: AdjustmentDirection;
  partyType: AdjustmentPartyType;
  net: number;
  tax: number;
  accounts: AdjustmentAccounts;
  label: string;
  /**
   * Supplier notes only: the part of the net amount that belongs to goods already consumed.
   * It goes to cost of sales instead of inventory so the ledger matches the inventory valuation.
   */
  cogs?: { accountId: string; amount: number };
}): AdjustmentJournalLine[] {
  const net = r2(p.net);
  const tax = r2(p.tax);
  const gross = r2(net + tax);
  const a = p.accounts;
  const cogsAmount = p.partyType === 'supplier' && p.cogs ? r2(Math.abs(p.cogs.amount)) : 0;
  const lines: AdjustmentJournalLine[] = [];
  const push = (accountId: string, debit: number, credit: number, lineMemo: string) => {
    if (debit > 0 || credit > 0) lines.push({ accountId, debit, credit, lineMemo });
  };

  if (p.partyType === 'customer') {
    if (p.direction === 'increase') {
      push(a.receivable, gross, 0, `زيادة ذمة العميل ${p.label}`);
      push(a.revenue, 0, net, `زيادة الإيراد ${p.label}`);
      push(a.outputVat, 0, tax, `ضريبة مخرجات ${p.label}`);
    } else {
      push(a.salesReturns, net, 0, `تخفيض الإيراد ${p.label}`);
      push(a.outputVat, tax, 0, `عكس ضريبة مخرجات ${p.label}`);
      push(a.receivable, 0, gross, `تخفيض ذمة العميل ${p.label}`);
    }
  } else if (p.direction === 'increase') {
    push(a.purchaseCost, r2(net - cogsAmount), 0, `زيادة تكلفة الشراء ${p.label}`);
    if (p.cogs) push(p.cogs.accountId, cogsAmount, 0, `زيادة تكلفة البضاعة المباعة ${p.label}`);
    push(a.inputVat, tax, 0, `ضريبة مدخلات ${p.label}`);
    push(a.payable, 0, gross, `زيادة ذمة المورد ${p.label}`);
  } else {
    push(a.payable, gross, 0, `تخفيض ذمة المورد ${p.label}`);
    push(a.purchaseCost, 0, r2(net - cogsAmount), `تخفيض تكلفة الشراء ${p.label}`);
    if (p.cogs) push(p.cogs.accountId, 0, cogsAmount, `تخفيض تكلفة البضاعة المباعة ${p.label}`);
    push(a.inputVat, 0, tax, `عكس ضريبة مدخلات ${p.label}`);
  }
  return lines;
}
