import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SupplierCreditApplicationService } from '../supplierCreditApplicationService.js';
import { toMinorUnits, MONEY_SCALE } from '../../lib/numeric.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
}));

const COMP = '11111111-1111-4111-8111-111111111111';
const SUP = '22222222-2222-4222-8222-222222222222';
const INVOICE = '77777777-7777-4777-8777-777777777771';
const AP = '55555555-5555-4555-8555-555555555551';
const INVENTORY = '55555555-5555-4555-8555-555555555552';
const COGS = '55555555-5555-4555-8555-555555555553';

let mockTx: { query: ReturnType<typeof vi.fn> };
let capturedLines: Array<{ accountId: string; debit: number; credit: number; lineMemo?: string }> = [];
let allocationCalls: any[] = [];
let applyResult = { inventory: '80.00', cogs: '120.00' };

function buildService() {
  const journalService: any = {
    createDraftEntry: vi.fn(async (_c: string, input: any) => {
      capturedLines = input.lines;
      return { id: 'je-draft' };
    }),
    postEntry: vi.fn().mockResolvedValue({ id: 'je-1' }),
  };
  const journalRepo: any = { allocateSequenceNumber: vi.fn().mockResolvedValue('SCN-000001') };
  const auditService: any = { record: vi.fn() };
  const settingsRepo: any = { getByCompanyId: vi.fn().mockResolvedValue({ accountsPayableAccountId: AP, cogsAccountId: COGS, inventoryAccountId: INVENTORY }) };
  const accountRepo: any = {
    findById: vi.fn(async (_c: string, id: string) => ({
      id,
      isPostable: true,
      isActive: true,
      accountType: id === COGS ? 'expense' : 'asset',
    })),
  };
  const configService: any = { resolveConfig: vi.fn().mockRejectedValue(new Error('no gl mapping in this test')) };
  // The valuation service is what knows how much of the invoiced quantity is still on hand and how much
  // has already been consumed; the credit note must not guess that split itself.
  const valuationService: any = {
    applySupplierAdjustmentNote: vi.fn(async (_c: string, input: any) => {
      allocationCalls.push(input);
      return {
        inventoryMoneyUnits: -toMinorUnits(applyResult.inventory, MONEY_SCALE),
        cogsMoneyUnits: -toMinorUnits(applyResult.cogs, MONEY_SCALE),
        nonStockMoneyUnits: 0n,
        adjustmentIds: ['adj-1'],
        stockLineCount: 1,
      };
    }),
    linkCostAdjustmentsJournal: vi.fn(async () => {}),
  };
  const svc = new SupplierCreditApplicationService(
    auditService, {} as any, settingsRepo, journalRepo, journalService, configService, accountRepo
  );
  (svc as any).valuationService = valuationService;
  return { svc, journalService, valuationService };
}

describe('supplier credit note price reduction is split between inventory and COGS', () => {
  beforeEach(() => {
    capturedLines = [];
    allocationCalls = [];
    applyResult = { inventory: '80.00', cogs: '120.00' };
    mockTx = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM purch_supplier_invoices')) {
          return {
            rows: [{
              id: INVOICE, status: 'posted', supplierId: SUP, total: '1000.00', credited: '0.00',
              paid: '0.00', applied: '0.00', refunded: '0.00', noted: '0.00',
            }],
          };
        }
        if (sql.includes('INSERT INTO purch_supplier_credit_notes')) {
          return { rows: [{ id: 'cn-1', supplierId: SUP, invoiceId: INVOICE, noteNo: 'SCN-000001', noteDate: '2026-12-03', amount: 200, counterAccountId: null, reason: null, journalEntryId: 'je-1' }] };
        }
        return { rows: [] };
      }),
    };
  });

  it('credits inventory for the part still on hand and COGS for the part already sold', async () => {
    const { svc, valuationService } = buildService();
    await svc.issueCreditNote(
      COMP,
      { invoiceId: INVOICE, amount: 200, splitPriceDifference: true, reason: 'خصم سعر من المورد' } as any,
      'user-1'
    );

    // The valuation engine is told the note lowers cost by 200 over receipt-linked lines only.
    expect(allocationCalls).toHaveLength(1);
    expect(allocationCalls[0]).toMatchObject({
      invoiceId: INVOICE,
      signedNetMoneyUnits: -toMinorUnits(200, MONEY_SCALE),
      sourceType: 'SUPPLIER_CREDIT_NOTE',
      stockLinesOnly: true,
    });
    // The cost adjustments it wrote are linked to the posted journal entry.
    expect(valuationService.linkCostAdjustmentsJournal).toHaveBeenCalledWith(COMP, ['adj-1'], 'je-1', expect.anything());
    const byAccount = new Map(capturedLines.map((l) => [l.accountId, l]));
    expect(byAccount.get(AP)).toMatchObject({ debit: 200, credit: 0 });
    expect(byAccount.get(INVENTORY)).toMatchObject({ debit: 0, credit: 80 });
    expect(byAccount.get(COGS)).toMatchObject({ debit: 0, credit: 120 });
    const debits = capturedLines.reduce((s, l) => s + l.debit, 0);
    const credits = capturedLines.reduce((s, l) => s + l.credit, 0);
    expect(Number(debits.toFixed(2))).toBe(Number(credits.toFixed(2)));
  });

  it('stops before posting when the engine split does not add up to the note amount', async () => {
    applyResult = { inventory: '80.00', cogs: '100.00' };
    const { svc, journalService } = buildService();
    await expect(
      svc.issueCreditNote(COMP, { invoiceId: INVOICE, amount: 200, splitPriceDifference: true } as any, 'user-1')
    ).rejects.toThrow(/لا يساوي مبلغ الإشعار/);
    expect(journalService.postEntry).not.toHaveBeenCalled();
  });

  it('still requires a counter account when the note is not a price reduction', async () => {
    const { svc } = buildService();
    await expect(
      svc.issueCreditNote(COMP, { invoiceId: INVOICE, amount: 200 } as any, 'user-1')
    ).rejects.toThrow(/الحساب المقابل مطلوب/);
  });
});
