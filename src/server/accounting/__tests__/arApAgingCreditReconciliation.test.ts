import { describe, it, expect, vi } from 'vitest';
import { OperationalReportsService } from '../operationalReportsService.js';

const COMP_ID = '11111111-1111-4111-8111-111111111111';

/**
 * QA-M3-01: the AR/AP aging summary is what users compare against the 1200 / 2100 control
 * accounts, so supplier credits must be reported as a separate line and netted out instead of
 * silently dropped by an `remaining > 0` filter.
 */
describe('OperationalReportsService — aging summary reconciles with the control accounts', () => {
  const cashRepo = { listByCompany: vi.fn().mockResolvedValue([]), sumMovements: vi.fn() } as any;
  const bankRepo = { listByCompany: vi.fn().mockResolvedValue([]) } as any;

  const arService = {
    getAgingReport: vi.fn().mockResolvedValue({
      items: [{ invoiceId: 'ar-1' }],
      customerSummaries: [
        {
          customerId: 'c1',
          customerCode: 'C1',
          customerNameAr: 'عميل مدين',
          invoiceCount: 1,
          totalOpenAmount: 4468,
          creditBalance: 0,
          netBalance: 4468,
          bucket0To30: 4468,
          bucket31To60: 0,
          bucket61Plus: 0,
        },
        {
          customerId: 'c2',
          customerCode: 'C2',
          customerNameAr: 'عميل دائن',
          invoiceCount: 1,
          totalOpenAmount: 0,
          creditBalance: 1140,
          netBalance: -1140,
          bucket0To30: 0,
          bucket31To60: 0,
          bucket61Plus: 0,
        },
      ],
      grandTotalOpen: 4468,
      grandTotal0To30: 4468,
      grandTotal31To60: 0,
      grandTotal61Plus: 0,
      grandTotalCredit: 1140,
      grandTotalNet: 3328,
    }),
  } as any;

  const apService = {
    listOpenItems: vi.fn().mockResolvedValue([
      {
        invoiceId: 'ap-1',
        supplierId: 's1',
        supplierCode: 'S1',
        supplierNameAr: 'مورد مدين',
        remainingOpenAmount: 200,
        signedBalance: 200,
        agingDays: 45,
      },
      {
        invoiceId: 'ap-2',
        supplierId: 's2',
        supplierCode: 'S2',
        supplierNameAr: 'مورد دائن',
        remainingOpenAmount: 0,
        signedBalance: -300,
        agingDays: 10,
      },
    ]),
  } as any;

  const mockTx = { query: vi.fn().mockResolvedValue({ rows: [] }) } as any;

  it('reports AR and AP credits separately and nets them into the totals', async () => {
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, mockTx);

    expect(aging.ar.totalOpen).toBe('4468.00');
    expect(aging.ar.totalCredit).toBe('1140.00');
    expect(aging.ar.totalNet).toBe('3328.00');

    expect(aging.ap.totalOpen).toBe('200.00');
    expect(aging.ap.totalCredit).toBe('300.00');
    expect(aging.ap.totalNet).toBe('-100.00');

    const supplierCredit = aging.ap.suppliers.find((s) => s.supplierId === 's2');
    expect(supplierCredit).toBeDefined();
    expect(supplierCredit!.totalOpenAmount).toBe('0.00');
    expect(supplierCredit!.creditBalance).toBe('300.00');
    expect(supplierCredit!.netBalance).toBe('-300.00');

    const arCredit = aging.ar.customers.find((c) => c.customerId === 'c2');
    expect(arCredit!.creditBalance).toBe('1140.00');
    expect(arCredit!.netBalance).toBe('-1140.00');

    expect(aging.netReceivablesMinusPayables).toBe('3428.00');
  });
});
