import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AdjustmentNoteService } from '../adjustmentNoteService.js';
import { ValidationError } from '../../http/errors.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
}));

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';
const SUPP = '33333333-3333-4333-8333-333333333333';
const SINV = '44444444-4444-4444-8444-444444444444';
const PINV = '55555555-5555-4555-8555-555555555555';
const NOTE = '66666666-6666-4666-8666-666666666666';

let mockTx: { query: ReturnType<typeof vi.fn> };
let invoiceRow: any;

function routeQuery(sql: string) {
  if (sql.includes('FROM sales_invoices') && sql.includes('FOR UPDATE')) return { rows: [invoiceRow] };
  if (sql.includes('FROM purch_supplier_invoices')) return { rows: [invoiceRow] };
  if (sql.includes('accounts_receivable_account_id')) return { rows: [{ ar: 'AR-ACC' }] };
  if (sql.includes('sales_revenue_account_id')) return { rows: [{ rev: 'REV-ACC' }] };
  if (sql.includes('sales_returns_account_id')) return { rows: [{ id: 'SRET-ACC' }] };
  if (sql.includes('vat_payable_account_id')) return { rows: [{ vat: 'OVAT-ACC' }] };
  if (sql.includes('vat_input_account_id')) return { rows: [{ vat: 'IVAT-ACC' }] };
  if (sql.includes('accounts_payable_account_id')) return { rows: [{ ap: 'AP-ACC' }] };
  if (sql.includes('inventory_account_id')) return { rows: [{ inv: 'INV-ACC' }] };
  return { rows: [] };
}

function buildService(overrides: { noteRepo?: any; journalService?: any } = {}) {
  const noteRepo: any = overrides.noteRepo ?? {
    createDraft: vi.fn(async (_c: string, data: any) => ({ id: NOTE, ...data, status: 'draft' })),
    sumPostedByInvoice: vi.fn(async () => '0'),
    findByIdForUpdate: vi.fn(),
    findById: vi.fn(),
    markPosted: vi.fn(),
    deleteDraft: vi.fn(),
  };
  const journalRepo: any = { allocateSequenceNumber: vi.fn(async () => 'ADJN-000001') };
  const journalService: any = overrides.journalService ?? {
    createDraftEntry: vi.fn(async () => ({ id: 'je-1' })),
    postEntry: vi.fn(async () => ({ id: 'je-1' })),
  };
  const auditService: any = { record: vi.fn(async () => undefined) };
  const svc = new AdjustmentNoteService(noteRepo, journalRepo, journalService, auditService);
  return { svc, noteRepo, journalRepo, journalService, auditService };
}

describe('adjustment note service (Egyptian increase/decrease notes)', () => {
  beforeEach(() => {
    invoiceRow = {
      id: SINV,
      status: 'posted',
      customer_id: CUST,
      supplier_id: null,
      invoice_no: 'SINV-000024',
      invoice_date: '2026-12-02',
      total: '1000.00',
    };
    mockTx = { query: vi.fn(async (sql: string) => routeQuery(sql)) };
  });

  it('refuses a note on an invoice that is not posted, before anything is saved', async () => {
    invoiceRow.status = 'draft';
    const { svc, noteRepo } = buildService();
    await expect(
      svc.createDraft(COMP, {
        direction: 'increase',
        partyType: 'customer',
        invoiceId: SINV,
        netAmount: 100,
        taxAmount: 14,
        reason: 'فرق سعر',
        noteDate: '2026-12-03',
      })
    ).rejects.toThrow(/فاتورة غير مرحلة/);
    expect(noteRepo.createDraft).not.toHaveBeenCalled();
  });

  it('refuses a note dated before its invoice', async () => {
    const { svc, noteRepo } = buildService();
    await expect(
      svc.createDraft(COMP, {
        direction: 'increase',
        partyType: 'customer',
        invoiceId: SINV,
        netAmount: 100,
        taxAmount: 14,
        reason: 'فرق سعر',
        noteDate: '2026-11-01',
      })
    ).rejects.toThrow(/لا يمكن أن يسبق تاريخ الفاتورة الأصلية/);
    expect(noteRepo.createDraft).not.toHaveBeenCalled();
  });

  it('refuses a decrease that exceeds what is left of the invoice', async () => {
    const { svc, noteRepo } = buildService({
      noteRepo: {
        createDraft: vi.fn(),
        sumPostedByInvoice: vi.fn(async (_c: string, p: any) => (p.direction === 'decrease' ? '980.00' : '0')),
      },
    });
    await expect(
      svc.createDraft(COMP, {
        direction: 'decrease',
        partyType: 'customer',
        invoiceId: SINV,
        netAmount: 30,
        taxAmount: 0,
        reason: 'خصم إضافي',
        noteDate: '2026-12-03',
      })
    ).rejects.toThrow(/تتجاوز المتبقي/);
    expect(noteRepo.createDraft).not.toHaveBeenCalled();
  });

  it('saves a draft with the direction and party it was given, and the total equal to net + tax', async () => {
    const { svc, noteRepo, auditService } = buildService();
    const note = await svc.createDraft(COMP, {
      direction: 'decrease',
      partyType: 'customer',
      invoiceId: SINV,
      netAmount: '100.005',
      taxAmount: '14',
      reason: 'خصم إضافي متفق عليه',
      noteDate: '2026-12-03',
    });
    expect(noteRepo.createDraft).toHaveBeenCalledTimes(1);
    const data = noteRepo.createDraft.mock.calls[0][1];
    expect(data).toMatchObject({
      direction: 'decrease',
      partyType: 'customer',
      customerId: CUST,
      supplierId: null,
      salesInvoiceId: SINV,
      supplierInvoiceId: null,
      netAmount: '100.01',
      taxAmount: '14.00',
      totalAmount: '114.01',
    });
    expect(note.id).toBe(NOTE);
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ADJUSTMENT_NOTE_CREATE' }),
      expect.anything()
    );
  });

  it('posts a customer increase note: balanced journal on AR / revenue / output VAT with a new ADJN number', async () => {
    const note = {
      id: NOTE,
      status: 'draft',
      direction: 'increase',
      partyType: 'customer',
      customerId: CUST,
      supplierId: null,
      salesInvoiceId: SINV,
      supplierInvoiceId: null,
      noteDate: '2026-12-03',
      reason: 'فرق سعر',
      netAmount: '100.00',
      taxAmount: '14.00',
      totalAmount: '114.00',
    };
    const { svc, noteRepo, journalRepo, journalService, auditService } = buildService({
      noteRepo: {
        findByIdForUpdate: vi.fn(async () => note),
        sumPostedByInvoice: vi.fn(async () => '0'),
        markPosted: vi.fn(async (_c: string, _i: string, no: string, je: string) => ({
          ...note,
          status: 'posted',
          noteNo: no,
          journalEntryId: je,
        })),
      },
    });

    const posted = await svc.post(COMP, NOTE);

    expect(journalRepo.allocateSequenceNumber).toHaveBeenCalledWith(COMP, 'adjustment_note', 'ADJN', mockTx);
    const jeInput = journalService.createDraftEntry.mock.calls[0][1];
    const lines = jeInput.lines;
    const debit = lines.reduce((s: number, l: any) => s + l.debit, 0);
    const credit = lines.reduce((s: number, l: any) => s + l.credit, 0);
    expect(Math.round(debit * 100) / 100).toBe(114);
    expect(Math.round(credit * 100) / 100).toBe(114);
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'AR-ACC', debit: 114, credit: 0 }),
        expect.objectContaining({ accountId: 'REV-ACC', debit: 0, credit: 100 }),
        expect.objectContaining({ accountId: 'OVAT-ACC', debit: 0, credit: 14 }),
      ])
    );
    expect(journalService.postEntry).toHaveBeenCalledWith(COMP, 'je-1', '', false, mockTx);
    expect(noteRepo.markPosted).toHaveBeenCalledWith(COMP, NOTE, 'ADJN-000001', 'je-1', null, mockTx);
    expect(posted.status).toBe('posted');
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ADJUSTMENT_NOTE_POST' }),
      expect.anything()
    );
  });

  it('posts a supplier decrease note against payable and purchase cost, never as other income', async () => {
    invoiceRow = {
      id: PINV,
      status: 'posted',
      customer_id: null,
      supplier_id: SUPP,
      invoice_no: 'PINV-000010',
      invoice_date: '2026-12-01',
      total: '500.00',
    };
    const note = {
      id: NOTE,
      status: 'draft',
      direction: 'decrease',
      partyType: 'supplier',
      customerId: null,
      supplierId: SUPP,
      salesInvoiceId: null,
      supplierInvoiceId: PINV,
      noteDate: '2026-12-03',
      reason: 'خصم من المورد بعد الاستلام',
      netAmount: '50.00',
      taxAmount: '0.00',
      totalAmount: '50.00',
    };
    const { svc, journalService } = buildService({
      noteRepo: {
        findByIdForUpdate: vi.fn(async () => note),
        sumPostedByInvoice: vi.fn(async () => '0'),
        markPosted: vi.fn(async (_c: string, _i: string, no: string, je: string) => ({
          ...note,
          status: 'posted',
          noteNo: no,
          journalEntryId: je,
        })),
      },
    });

    await svc.post(COMP, NOTE);

    const lines = journalService.createDraftEntry.mock.calls[0][1].lines;
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: 'AP-ACC', debit: 50, credit: 0 }),
        expect.objectContaining({ accountId: 'INV-ACC', debit: 0, credit: 50 }),
      ])
    );
    // no revenue line on a supplier note: a supplier discount reduces cost, it is not income
    expect(lines.find((l: any) => l.accountId === 'REV-ACC')).toBeUndefined();
  });

  it('refuses to post the same note twice (no second journal entry)', async () => {
    const { svc, journalService } = buildService({
      noteRepo: {
        findByIdForUpdate: vi.fn(async () => ({
          id: NOTE,
          status: 'posted',
          direction: 'increase',
          partyType: 'customer',
          salesInvoiceId: SINV,
          netAmount: '100.00',
          taxAmount: '14.00',
          noteDate: '2026-12-03',
          reason: 'فرق سعر',
        })),
      },
    });
    await expect(svc.post(COMP, NOTE)).rejects.toThrow(ValidationError);
    await expect(svc.post(COMP, NOTE)).rejects.toThrow(/مرحّل مسبقًا/);
    expect(journalService.createDraftEntry).not.toHaveBeenCalled();
  });
});
