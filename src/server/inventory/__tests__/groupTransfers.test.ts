import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GroupTransferService } from '../groupTransferService.js';

const FRO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TO = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OUTSIDER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const WH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ITEM = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const TRANSFER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const RECV = 'acct-recv';
const PAY = 'acct-pay';

const { txRef, issued, received } = vi.hoisted(() => ({
  txRef: { current: null as any },
  issued: [] as any[],
  received: [] as any[],
}));

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn(async (_c: string, fn: (tx: any) => Promise<any>) => fn(txRef.current)),
}));
vi.mock('../../accounting/journalService.js', () => ({
  defaultJournalService: { reverseEntry: vi.fn(async () => ({ id: 'je-rev', status: 'posted' })) },
  JournalService: vi.fn(),
}));
vi.mock('../../audit/auditService.js', () => ({
  defaultAuditService: { record: vi.fn(async () => undefined) },
  AuditService: vi.fn(() => ({ record: vi.fn(async () => undefined) })),
}));
vi.mock('../stockService.js', () => ({
  defaultStockService: {
    issueStock: vi.fn(async (companyId: string, input: any) => {
      issued.push({ companyId, input });
      return { balance: {}, movement: { id: 'mv-1' }, journalEntryId: 'je-ship', unitCost: 25, totalCost: 25 * Number(input.qty) };
    }),
    receiveStock: vi.fn(async (companyId: string, input: any) => {
      received.push({ companyId, input });
      return { balance: {}, movement: { id: 'mv-2' }, journalEntryId: 'je-recv', unitCost: input.unitCost, totalCost: input.unitCost * Number(input.qty) };
    }),
  },
  StockService: vi.fn(),
}));
vi.mock('../itemRepository.js', () => ({
  defaultItemRepository: {
    findById: vi.fn(async (_c: string, id: string) => ({ id, code: 'IT-1', nameAr: 'صنف', isActive: true })),
    findByCode: vi.fn(async (_c: string, code: string) => ({ id: `to-${code}`, code, isActive: true })),
  },
}));
vi.mock('../warehouseRepository.js', () => ({
  defaultWarehouseRepository: { findById: vi.fn(async (_c: string, id: string) => ({ id, isActive: true, orgUnitId: null })) },
}));
vi.mock('../../accounting/accountRepository.js', () => ({
  defaultAccountRepository: { findById: vi.fn(async (_c: string, id: string) => ({ id, isActive: true, isPostable: true, accountType: id === RECV ? 'asset' : 'liability' })) },
}));
vi.mock('../../org/companySettingsRepository.js', () => ({
  defaultCompanySettingsRepository: { getByCompanyId: vi.fn(async () => ({ defaultCurrencyCode: 'EGP' })) },
}));

interface Opts {
  partner?: boolean;
  receivable?: string | null;
  payable?: string | null;
  transferStatus?: string;
  transferLines?: any[];
  fx?: number;
  cancelStatus?: string;
}

function build(opts: Opts = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const tx: any = {
    query: vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (/FROM company_group_members/.test(sql)) {
        return { rows: opts.partner === false ? [] : [{ groupId: 'grp-1' }] };
      }
      if (/FROM company_intercompany_accounts/.test(sql)) {
        const company = params[0];
        if (company === FRO) return { rows: opts.receivable === undefined ? [{ receivableAccountId: RECV, payableAccountId: null }] : opts.receivable ? [{ receivableAccountId: opts.receivable, payableAccountId: null }] : [] };
        return { rows: opts.payable === undefined ? [{ receivableAccountId: null, payableAccountId: PAY }] : opts.payable ? [{ receivableAccountId: null, payableAccountId: opts.payable }] : [] };
      }
      if (/FROM group_transfers WHERE from_company_id/.test(sql)) return { rows: [] };
      if (/INSERT INTO group_transfers/.test(sql)) return { rows: [{ id: TRANSFER, transferNo: 7 }] };
      if (/INSERT INTO group_transfer_lines/.test(sql)) return { rows: [] };
      if (/FROM group_transfers\s+WHERE id = \$1 AND from_company_id/.test(sql)) {
        return { rows: opts.cancelStatus === 'missing' ? [] : [{ id: TRANSFER, status: opts.cancelStatus || 'shipped', reference: 'GT-1', fromWarehouseId: WH }] };
      }
      if (/from_item_id as "fromItemId"/.test(sql)) {
        return { rows: [{ id: 'l1', fromItemId: ITEM, qtyShipped: 10, unitCost: 25, shipJournalId: 'je-ship' }] };
      }
      if (/FROM group_transfers WHERE id = \$1 AND to_company_id/.test(sql)) {
        return { rows: opts.transferStatus === 'missing' ? [] : [{ id: TRANSFER, status: opts.transferStatus || 'shipped', reference: 'GT-1', fxRate: opts.fx ?? 1 }] };
      }
      if (/FROM group_transfer_lines WHERE transfer_id/.test(sql)) {
        return { rows: opts.transferLines || [{ id: 'l1', toItemId: 'to-IT-1', itemCode: 'IT-1', qtyShipped: 10, unitCost: 25, totalCost: 250 }] };
      }
      return { rows: [] };
    }),
  };
  txRef.current = tx;
  return { svc: new GroupTransferService(), calls };
}

const shipInput = (over: any = {}) => ({
  toCompanyId: TO,
  fromWarehouseId: WH,
  reference: 'GT-1',
  lines: [{ itemId: ITEM, qty: 4 }],
  ...over,
});

beforeEach(() => {
  issued.length = 0;
  received.length = 0;
});

describe('intercompany transfer — ship leg', () => {
  it('GT-1 ships at cost, posts the receivable as the contra, and records a transfer_out movement', async () => {
    const { svc } = build();
    const res = await svc.ship(FRO, shipInput(), 'u1');
    expect(res.status).toBe('shipped');
    expect(res.totalCost).toBe(100);
    expect(issued).toHaveLength(1);
    expect(issued[0].input.expenseAccountId).toBe(RECV);
    expect(issued[0].input.movementType).toBe('transfer_out');
    expect(issued[0].input.valuationSourceType).toBe('INTERCOMPANY_TRANSFER');
    expect(issued[0].input.qty).toBe(4);
  });

  it('GT-2 refuses a transfer to the same company before touching the database', async () => {
    const { svc, calls } = build();
    await expect(svc.ship(FRO, shipInput({ toCompanyId: FRO }), 'u1')).rejects.toThrow(/لا يمكن التحويل إلى نفس الشركة/);
    expect(calls).toHaveLength(0);
    expect(issued).toHaveLength(0);
  });

  it('GT-3 refuses a company outside the active group', async () => {
    const { svc } = build({ partner: false });
    await expect(svc.ship(FRO, shipInput({ toCompanyId: OUTSIDER }), 'u1')).rejects.toThrow(/ليستا في نفس المجموعة/);
    expect(issued).toHaveLength(0);
  });

  it('GT-4 refuses shipping when the sender has no intercompany receivable account', async () => {
    const { svc } = build({ receivable: null });
    await expect(svc.ship(FRO, shipInput(), 'u1')).rejects.toThrow(/MISSING_ACCOUNTING_MAPPING/);
    expect(issued).toHaveLength(0);
  });

  it('GT-5 refuses shipping when the receiver has no intercompany payable account', async () => {
    const { svc } = build({ payable: null });
    await expect(svc.ship(FRO, shipInput(), 'u1')).rejects.toThrow(/MISSING_ACCOUNTING_MAPPING/);
    expect(issued).toHaveLength(0);
  });

  it('GT-6 refuses a duplicated item on two lines', async () => {
    const { svc } = build();
    await expect(
      svc.ship(FRO, shipInput({ lines: [{ itemId: ITEM, qty: 1 }, { itemId: ITEM, qty: 2 }] }), 'u1')
    ).rejects.toThrow(/الصنف مكرر/);
  });
});

describe('intercompany transfer — receive leg', () => {
  it('GT-7 receives in full and posts the payable as the contra at the transferred cost', async () => {
    const { svc } = build();
    const res = await svc.receive(TO, TRANSFER, { warehouseId: WH }, 'u1');
    expect(res.status).toBe('received');
    expect(received).toHaveLength(1);
    expect(received[0].input.expenseAccountId).toBe(PAY);
    expect(received[0].input.unitCost).toBe(25);
    expect(received[0].input.qty).toBe(10);
  });

  it('GT-8 a short receipt closes the transfer as received_short and only receives what arrived', async () => {
    const { svc } = build();
    const res = await svc.receive(TO, TRANSFER, { warehouseId: WH, lines: [{ lineId: 'l1', qtyReceived: 6 }] }, 'u1');
    expect(res.status).toBe('received_short');
    expect(received[0].input.qty).toBe(6);
    expect(res.totalCost).toBe(150);
  });

  it('GT-9 refuses a receipt quantity above the shipped quantity', async () => {
    const { svc } = build();
    await expect(
      svc.receive(TO, TRANSFER, { warehouseId: WH, lines: [{ lineId: 'l1', qtyReceived: 11 }] }, 'u1')
    ).rejects.toThrow(/يجب أن تكون بين 0 والكمية المشحونة/);
    expect(received).toHaveLength(0);
  });

  it('GT-10 refuses a line id that does not belong to this transfer', async () => {
    const { svc } = build();
    await expect(
      svc.receive(TO, TRANSFER, { warehouseId: WH, lines: [{ lineId: 'other', qtyReceived: 1 }] }, 'u1')
    ).rejects.toThrow(/سطر غير تابع لهذا التحويل/);
  });

  it('GT-11 refuses to receive a transfer twice', async () => {
    const { svc } = build({ transferStatus: 'received' });
    await expect(svc.receive(TO, TRANSFER, { warehouseId: WH }, 'u1')).rejects.toThrow(/تم استلام هذا التحويل بالفعل/);
    expect(received).toHaveLength(0);
  });

  it('GT-13 refuses a receipt of zero on every line instead of closing the transfer empty', async () => {
    const { svc } = build();
    await expect(
      svc.receive(TO, TRANSFER, { warehouseId: WH, lines: [{ lineId: 'l1', qtyReceived: 0 }] }, 'u1')
    ).rejects.toThrow(/بكمية صفر في كل السطور/);
    expect(received).toHaveLength(0);
  });

  it('GT-14 the receiving document converts once: posted total equals the shipped total at the transfer rate, not per-line drift', async () => {
    // 2 lines x 1 unit at 3.333333 shipped = 6.6666; at fx 1.0001 the document must book 6.67.
    // Converting each line's unit cost separately gives 3.33 + 3.33 = 6.66 - a piaster lost with no
    // account holding it.
    const { svc } = build({
      fx: 1.0001,
      transferLines: [
        { id: 'l1', toItemId: 'to-IT-1', itemCode: 'IT-1', qtyShipped: 1, unitCost: 3.333333, totalCost: 3.3333 },
        { id: 'l2', toItemId: 'to-IT-2', itemCode: 'IT-2', qtyShipped: 1, unitCost: 3.333333, totalCost: 3.3333 },
      ],
    });
    const res = await svc.receive(TO, TRANSFER, { warehouseId: WH }, 'u1');
    const posted = received.reduce((sum, r) => sum + Math.round(r.input.unitCost * r.input.qty * 100) / 100, 0);
    expect(Math.round(posted * 100) / 100).toBe(6.67);
    expect(res.totalCost).toBe(6.67);
  });

  it('GT-15 cancelling a shipped transfer returns the stock at the issued cost, posts the reversal once (no second reverseEntry) and closes it as canceled', async () => {
    const { svc } = build();
    const res = await svc.cancel(FRO, TRANSFER, 'شُحن بالغلط', 'u1');
    expect(res.status).toBe('canceled');
    expect(received).toHaveLength(1);
    expect(received[0].input.costSource).toBe('REVERSAL');
    expect(received[0].input.qty).toBe(10);
    expect(received[0].input.unitCost).toBe(25);
    expect(received[0].input.expenseAccountId).toBe(RECV);
    const { defaultJournalService } = await import('../../accounting/journalService.js');
    expect(defaultJournalService.reverseEntry).not.toHaveBeenCalled();
  });

  it('GT-16 refuses to cancel a transfer that was already received', async () => {
    const { svc } = build({ cancelStatus: 'received' });
    await expect(svc.cancel(FRO, TRANSFER, 'سبب', 'u1')).rejects.toThrow(/تم استلامه/);
    expect(received).toHaveLength(0);
  });

  it('GT-17 refuses to cancel a transfer that is not the sender\'s', async () => {
    const { svc } = build({ cancelStatus: 'missing' });
    await expect(svc.cancel(FRO, TRANSFER, 'سبب', 'u1')).rejects.toThrow(/غير موجود لهذه الشركة المُرسلة/);
  });

  it('GT-18 refuses a cancellation with no typed reason', async () => {
    const { svc } = build();
    await expect(svc.cancel(FRO, TRANSFER, '   ', 'u1')).rejects.toThrow(/سبب إلغاء التحويل مطلوب/);
    expect(received).toHaveLength(0);
  });

  it('GT-12 refuses a transfer that does not belong to the receiving company', async () => {
    const { svc } = build({ transferStatus: 'missing' });
    await expect(svc.receive(TO, TRANSFER, { warehouseId: WH }, 'u1')).rejects.toThrow(/التحويل غير موجود لهذه الشركة/);
  });
});
