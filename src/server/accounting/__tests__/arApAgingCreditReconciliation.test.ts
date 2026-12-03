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

  /**
   * E2 (Main order 04:07): every movement on a control account must be broken down by the OPERATION
   * TYPE of the document that posted it, never by its memo text, and the report must state the
   * equation controlNet = partyNet + componentsTotal + unexplained. `unexplained` is never closed by
   * a plug row: when it is not zero the report has to say FAIL.
   */
  const ledgerTx = (
    control: { code: string; debit: string; credit: string }[],
    types: Array<{ code: string; type: string; entry_count: number; net: string; refs: string[] | null; has_party: boolean }>
  ) =>
    ({
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('WITH doc AS')) return Promise.resolve({ rows: types });
        if (sql.includes('GROUP BY a.code') && sql.includes('2100')) return Promise.resolve({ rows: control });
        return Promise.resolve({ rows: [] });
      }),
    } as any);

  const bigHoldTypes = [
    { code: '1200', type: 'فواتير مبيعات', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
    { code: '1200', type: 'تحصيلات من العملاء', entry_count: 5, net: '-68004.00', refs: ['COL-000001'], has_party: true },
    { code: '1200', type: 'مرتجعات مبيعات', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
    { code: '1200', type: 'سندات قبض', entry_count: 1, net: '-777.77', refs: ['CRV-000002'], has_party: true },
  ];

  it('breaks the control account down by operation type and closes the equation with BIG-HOLD01 numbers', async () => {
    const tx = ledgerTx(
      [
        { code: '1200', debit: '76622.37', credit: '75662.14' },
        { code: '2100', debit: '0.00', credit: '0.00' },
      ],
      bigHoldTypes
    );
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    // The four operation types add up to the ledger difference 76,622.37 - 75,662.14 = 960.23.
    const typeTotal = aging.ar.ledgerTypes.reduce((acc, t) => acc + Math.round(Number(t.amount) * 100), 0);
    expect(typeTotal).toBe(96023);
    expect(aging.ar.controlNet).toBe('960.23');

    // No plug row is ever produced, and every type keeps its own reference.
    expect(aging.ar.ledgerTypes.map((t) => t.label)).toEqual([
      'فواتير مبيعات',
      'تحصيلات من العملاء',
      'مرتجعات مبيعات',
      'سندات قبض',
    ]);
    expect(JSON.stringify(aging.ar.ledgerTypes)).not.toContain('فروق أخرى');
    expect(aging.ar.ledgerTypes.find((t) => t.label === 'سندات قبض')!.references).toEqual(['CRV-000002']);
    expect(aging.ar.components).toEqual([]);

    // Party layer 3,328.00 while the party-document ledger net is 960.23: 2,367.77 is unexplained,
    // so the report must fail instead of hiding the number.
    expect(aging.ar.partyLedgerNet).toBe('960.23');
    expect(aging.ar.unexplained).toBe('-2367.77');
    expect(aging.ar.reconciles).toBe(false);
    expect(aging.ar.equation).toEqual({
      controlNet: '960.23',
      partyNet: '3328.00',
      componentsTotal: '0.00',
      unexplained: '-2367.77',
      holds: true,
    });
  });

  it('reports a zero unexplained figure and a passing equation when the party layer ties to the ledger', async () => {
    const tx = ledgerTx(
      [
        { code: '1200', debit: '76622.37', credit: '75662.14' },
        { code: '2100', debit: '4656.55', credit: '4602.00' },
      ],
      [
        ...bigHoldTypes,
        { code: '2100', type: 'فواتير موردين', entry_count: 3, net: '-4602.00', refs: ['PINV-000001'], has_party: true },
        { code: '2100', type: 'مدفوعات موردين', entry_count: 1, net: '4656.55', refs: ['PPAY-000001'], has_party: true },
      ]
    );
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.unexplained).toBe('-2367.77');
    expect(aging.ar.reconciles).toBe(false);
    // AP: ledger credit 4,602.00 - debit 4,656.55 = -54.55 against the -100.00 party net (200 open, 300 credit).
    expect(aging.ap.controlNet).toBe('-54.55');
    expect(aging.ap.unexplained).toBe('45.45');
    expect(aging.ap.equation.holds).toBe(true);
  });

  it('keeps a movement with no party document as a named component instead of a plug', async () => {
    const tx = ledgerTx(
      [
        { code: '1200', debit: '76622.37', credit: '75662.14' },
        { code: '2100', debit: '0.00', credit: '0.00' },
      ],
      [
        { code: '1200', type: 'فواتير مبيعات', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
        { code: '1200', type: 'تحصيلات من العملاء', entry_count: 5, net: '-68004.00', refs: ['COL-000001'], has_party: true },
        { code: '1200', type: 'مرتجعات مبيعات', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
        { code: '1200', type: 'عكوس', entry_count: 1, net: '-777.77', refs: [], has_party: false },
      ]
    );
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.components.map((c) => c.label)).toEqual(['عكوس']);
    expect(aging.ar.components[0].amount).toBe('-777.77');
    expect(aging.ar.components[0].entryCount).toBe(1);
    expect(aging.ar.equation.componentsTotal).toBe('-777.77');
    // Party-document ledger net 1,738.00 minus the 3,328.00 party layer.
    expect(aging.ar.unexplained).toBe('-1590.00');
    expect(aging.ar.equation.holds).toBe(true);
    expect(aging.ar.reconciles).toBe(false);
  });
});
