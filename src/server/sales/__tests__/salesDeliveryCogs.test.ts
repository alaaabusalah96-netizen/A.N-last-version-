import { describe, it, expect, vi, beforeEach } from 'vitest';

// The valuation layer and the period guard are DB-backed; stub them so this test is about the
// delivery's own accounting behaviour only.
vi.mock('../../inventory/inventoryValuationService.js', () => ({
  defaultInventoryValuationService: {
    processIssue: vi.fn(async () => ({ totalCost: 250.5, unitCost: 25.05, movement: { id: 'vm-1' } })),
  },
}));
vi.mock('../../accounting/periodService.js', () => ({
  assertOpenPeriodForDate: vi.fn(async () => undefined),
}));

import { SalesDeliveryService } from '../salesDeliveryService.js';

const COMP = '11111111-1111-4111-8111-111111111111';
const NOTE = '44444444-4444-4444-8444-444444444444';
const LINE = '55555555-5555-4555-8555-555555555555';
const WH = '66666666-6666-4666-8666-666666666666';
const ITEM = '77777777-7777-4777-8777-777777777777';
const COGS_ACC = '88888888-8888-4888-8888-888888888888';
const INV_ACC = '99999999-9999-4999-8999-999999999999';

const note: any = {
  id: NOTE,
  companyId: COMP,
  warehouseId: WH,
  customerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  deliveryDate: '2026-12-01',
  status: 'draft',
  lines: [{ id: LINE, itemId: ITEM, itemNameAr: 'صنف', qty: 10 }],
};

function makeService(overrides: any = {}) {
  const deliveryRepo: any = {
    findByIdForUpdate: vi.fn(async () => ({ ...note })),
    findById: vi.fn(async () => ({ ...note, status: 'posted', deliveryNo: 'DLV-1' })),
    markPosted: vi.fn(async () => undefined),
    ...overrides.deliveryRepo,
  };
  const customerRepo: any = { findById: vi.fn(async () => ({ id: note.customerId, isActive: true })) };
  const stockRepo: any = {
    getBalanceForUpdate: vi.fn(async () => ({ qty: 100 })),
    decrementBalance: vi.fn(async () => true),
    createMovement: vi.fn(async () => undefined),
  };
  const journalRepo: any = { allocateSequenceNumber: vi.fn(async () => 'DLV-1') };
  const auditService: any = { record: vi.fn(async () => undefined) };
  const journalService: any = {
    createDraftEntry: vi.fn(async () => ({ id: 'je-1' })),
    postEntry: vi.fn(async () => ({ id: 'je-1', status: 'posted' })),
  };
  const tx: any = {
    query: vi.fn(async (sql: string) => {
      if (/FROM inv_warehouses/i.test(sql)) return { rows: [{ id: WH, is_active: true }] };
      if (/FROM company_settings/i.test(sql)) {
        return { rows: [{ cogsAccountId: COGS_ACC, inventoryAccountId: INV_ACC }] };
      }
      if (/FROM accounts/i.test(sql)) {
        return {
          rows: [
            { id: COGS_ACC, code: '5100', nameAr: 'تكلفة البضاعة المباعة', accountType: 'expense', isActive: true, isPostable: true },
            { id: INV_ACC, code: '1200', nameAr: 'المخزون', accountType: 'asset', isActive: true, isPostable: true },
          ],
        };
      }
      return { rows: [] };
    }),
  };
  const service = new (SalesDeliveryService as any)(deliveryRepo, customerRepo, stockRepo, journalRepo, auditService, journalService);
  return { service, tx, journalService, deliveryRepo, stockRepo };
}

describe('postDelivery — COGS is posted with the delivery, not with the invoice', () => {
  beforeEach(() => vi.clearAllMocks());

  it('posts one balanced COGS/inventory entry dated the delivery date when the note is posted', async () => {
    const { service, tx, journalService } = makeService();
    await service.postDelivery(COMP, NOTE, 'user-1', tx);

    expect(journalService.createDraftEntry).toHaveBeenCalledTimes(1);
    const [, draft] = journalService.createDraftEntry.mock.calls[0];
    expect(draft.entryDate).toBe('2026-12-01');
    const lines = draft.lines as Array<{ accountId: string; debit: number; credit: number }>;
    const cogs = lines.find((l) => l.accountId === COGS_ACC);
    const inv = lines.find((l) => l.accountId === INV_ACC);
    expect(cogs).toBeTruthy();
    expect(inv).toBeTruthy();
    expect(Number(cogs!.debit)).toBeCloseTo(250.5, 2);
    expect(Number(inv!.credit)).toBeCloseTo(250.5, 2);
    expect(journalService.postEntry).toHaveBeenCalledTimes(1);
  });

  it('links the posted entry back to the delivery so the invoice can tell COGS is already booked', async () => {
    const { service, tx } = makeService();
    await service.postDelivery(COMP, NOTE, 'user-1', tx);
    const sql = (tx.query as any).mock.calls.map((c: any[]) => String(c[0])).join('\n');
    expect(sql).toMatch(/UPDATE sales_delivery_notes[\s\S]*cogs_journal_entry_id/i);
  });
});
