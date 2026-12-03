import { describe, it, expect, vi } from 'vitest';
import { ArAgingService } from '../arAgingService.js';

const COMP_ID = '11111111-1111-4111-8111-111111111111';
const CUST_DEBIT = '22222222-2222-4222-8222-222222222222';
const CUST_CREDIT = '33333333-3333-4333-8333-333333333333';

/**
 * QA-M3-01: the AR aging report must reconcile with the AR control account, so a customer
 * whose posted balance is a credit (fully collected invoice later fully returned) has to appear
 * with a negative balance instead of being dropped by a `remaining > 0` filter.
 */
describe('ArAgingService — the party layer follows the ledger posting date, not the document date', () => {
  it('nets a reversed invoice and its return into the invoice balance instead of dropping the row', async () => {
    const seen: string[] = [];
    const executor = {
      query: vi.fn().mockImplementation((sql: string) => {
        seen.push(sql);
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    await new ArAgingService().getAgingReport(COMP_ID, executor);
    const sql = seen.join('\n');
    expect(sql).toContain('ledger AS (');
    expect(sql).toContain('e2.id = e1.reversed_by_entry_id');
    // م2: the row amount comes from the AR lines of the invoice chain only. The old fallback to
    // i.total_amount is what kept a future-dated document at full value when its entry was outside
    // the cut-off, so the row is now decided by its net (led.net IS NOT NULL) instead.
    expect(sql).not.toContain('COALESCE(led.net, i.total_amount)');
    expect(sql).toContain('led.net IS NOT NULL');
  });
});

describe('ArAgingService — credit balances reconcile with the AR control account', () => {
  it('shows credit-only customers as negative and nets them into the grand total', async () => {
    const executor = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        return Promise.resolve({
        rows: [
          {
            invoiceId: 'inv-1',
            invoiceNo: 'SINV-00001',
            invoiceDate: '2026-11-10',
            dueDate: '2026-11-10',
            customerId: CUST_DEBIT,
            customerCode: 'CUST-01',
            customerNameAr: 'عميل النور',
            invoiceTotal: '500',
            collectedAmount: '200',
            remainingOpenAmount: '300',
            agingDays: 6,
          },
          {
            invoiceId: 'inv-2',
            invoiceNo: 'SINV-00002',
            invoiceDate: '2026-10-01',
            dueDate: '2026-10-01',
            customerId: CUST_CREDIT,
            customerCode: 'CUST-02',
            customerNameAr: 'عميل الشرق',
            invoiceTotal: '777.77',
            collectedAmount: '777.77',
            remainingOpenAmount: '-777.77',
            agingDays: 20,
          },
        ],
        });
      }),
    } as any;

    const report = await new ArAgingService().getAgingReport(COMP_ID, executor);

    expect(report.grandTotalOpen).toBe(300);
    expect(report.grandTotalCredit).toBe(777.77);
    expect(report.grandTotalNet).toBe(-477.77);

    const creditRow = report.items.find((i) => i.customerId === CUST_CREDIT);
    expect(creditRow).toBeDefined();
    expect(creditRow!.bucket).toBe('credit');
    expect(creditRow!.remainingOpenAmount).toBe(0);
    expect(creditRow!.creditAmount).toBe(777.77);
    expect(creditRow!.signedOpenAmount).toBe(-777.77);

    const creditCustomer = report.customerSummaries.find((c) => c.customerId === CUST_CREDIT);
    expect(creditCustomer).toBeDefined();
    expect(creditCustomer!.totalOpenAmount).toBe(0);
    expect(creditCustomer!.creditBalance).toBe(777.77);
    expect(creditCustomer!.netBalance).toBe(-777.77);
    expect(creditCustomer!.bucket0To30).toBe(0);

    const debitCustomer = report.customerSummaries.find((c) => c.customerId === CUST_DEBIT);
    expect(debitCustomer!.netBalance).toBe(300);
    expect(debitCustomer!.creditBalance).toBe(0);
  });

  it('keeps the customer credit inside the aging buckets when the invoice still has an open part', async () => {
    const executor = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        return Promise.resolve({
        rows: [
          {
            invoiceId: 'inv-3',
            invoiceNo: 'SINV-00003',
            invoiceDate: '2026-09-01',
            dueDate: '2026-09-01',
            customerId: CUST_DEBIT,
            customerCode: 'CUST-01',
            customerNameAr: 'عميل النور',
            invoiceTotal: '1000',
            collectedAmount: '100',
            remainingOpenAmount: '900',
            agingDays: 92,
          },
          {
            invoiceId: 'inv-4',
            invoiceNo: 'SINV-00004',
            invoiceDate: '2026-11-01',
            dueDate: '2026-11-01',
            customerId: CUST_DEBIT,
            customerCode: 'CUST-01',
            customerNameAr: 'عميل النور',
            invoiceTotal: '200',
            collectedAmount: '200',
            remainingOpenAmount: '-200',
            agingDays: 31,
          },
        ],
        });
      }),
    } as any;

    const report = await new ArAgingService().getAgingReport(COMP_ID, executor);

    expect(report.grandTotal61Plus).toBe(900);
    expect(report.grandTotal31To60).toBe(0);
    expect(report.grandTotalCredit).toBe(200);
    expect(report.grandTotalNet).toBe(700);

    const summary = report.customerSummaries.find((c) => c.customerId === CUST_DEBIT)!;
    expect(summary.totalOpenAmount).toBe(900);
    expect(summary.creditBalance).toBe(200);
    expect(summary.netBalance).toBe(700);
    expect(summary.bucket61Plus).toBe(900);
  });
});

/**
 * م4: the ledger chain was a three-way OR on the join. With nothing indexing the reversal column
 * that plan is a nested loop over every pair of entries (measured on the perf dataset: 5,998,000
 * pairs discarded by the join filter, 1,581 ms per run). Each arm is now its own join, so the
 * planner can use idx_journal_entries_company_reversed_by (migration 124).
 */
describe('ArAgingService — the ledger chain is read through separate indexed joins', () => {
  it('joins the posting, the entry it reverses and the entry that reverses it through three arms', async () => {
    const seen: string[] = [];
    const executor = {
      query: vi.fn().mockImplementation((sql: string) => {
        seen.push(sql);
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    await new ArAgingService().getAgingReport(COMP_ID, executor);
    const sql = seen.join('\n');
    expect(sql).not.toMatch(/OR\s+e2\.reversed_by_entry_id\s*=\s*e1\.id/);
    expect(sql).toContain('ledger_lines AS (');
    expect((sql.match(/JOIN journal_entries e2 ON e2\.id = e1\.id\b/g) || []).length).toBe(1);
    expect((sql.match(/JOIN journal_entries e2 ON e2\.id = e1\.reversed_by_entry_id\b/g) || []).length).toBe(1);
    expect((sql.match(/JOIN journal_entries e2 ON e2\.reversed_by_entry_id = e1\.id\b/g) || []).length).toBe(1);
  });
});
