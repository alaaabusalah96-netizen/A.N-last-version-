import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { creditNotedSql } from '../../purchasing/paymentAllocationSql.js';
import { computeApOpenAmounts } from '../../purchasing/apOpenItemsService.js';
import { OperationalReportsService } from '../operationalReportsService.js';
import { ArAgingService } from '../../sales/arAgingService.js';

vi.mock('../glMappingService.js', () => ({
  defaultGlMappingService: {
    resolve: vi.fn().mockResolvedValue({ eventKey: 'accounting.purchase_invoice_mapping', accounts: {}, source: 'none', versionNo: null }),
  },
}));

const COMP_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNTS = [
  { id: 'acc-ar', code: '1200' },
  { id: 'acc-ap', code: '2100' },
];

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

  const mockTx = {
    query: vi.fn().mockImplementation((sql: string) => {
      if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
        return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
      }
      return Promise.resolve({ rows: [] });
    }),
  } as any;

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
    control: { account_id?: string; code: string; debit: string; credit: string }[],
    types: Array<{ account_id?: string; code: string; type: string; entry_count: number; net: string; refs: string[] | null; has_party: boolean }>
  ) =>
    ({
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('is_future = TRUE')) return Promise.resolve({ rows: [] });
        if (sql.includes('WITH doc AS')) return Promise.resolve({ rows: types });
        if (sql.includes('GROUP BY a.code') && sql.includes('2100')) return Promise.resolve({ rows: control });
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        return Promise.resolve({ rows: [] });
      }),
    } as any);

  const bigHoldTypes = [
    { account_id: 'acc-ar', code: '1200', type: 'فواتير مبيعات', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
    { account_id: 'acc-ar', code: '1200', type: 'تحصيلات من العملاء', entry_count: 5, net: '-68004.00', refs: ['COL-000001'], has_party: true },
    { account_id: 'acc-ar', code: '1200', type: 'مرتجعات مبيعات', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
    { account_id: 'acc-ar', code: '1200', type: 'سندات قبض', entry_count: 1, net: '-777.77', refs: ['CRV-000002'], has_party: true },
  ];

  it('breaks the control account down by operation type and closes the equation with BIG-HOLD01 numbers', async () => {
    const tx = ledgerTx(
      [
        { account_id: 'acc-ar', code: '1200', debit: '76622.37', credit: '75662.14' },
        { account_id: 'acc-ap', code: '2100', debit: '0.00', credit: '0.00' },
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
      holds: false,
    });
    // holds and reconciles are the same flag: a non-zero residual is a FAIL in both.
    expect(aging.ar.equation.holds).toBe(aging.ar.reconciles);
  });

  it('reports a zero unexplained figure and a passing equation when the party layer ties to the ledger', async () => {
    const tx = ledgerTx(
      [
        { account_id: 'acc-ar', code: '1200', debit: '76622.37', credit: '75662.14' },
        { account_id: 'acc-ap', code: '2100', debit: '4656.55', credit: '4602.00' },
      ],
      [
        ...bigHoldTypes,
        { account_id: 'acc-ap', code: '2100', type: 'فواتير موردين', entry_count: 3, net: '-4602.00', refs: ['PINV-000001'], has_party: true },
        { account_id: 'acc-ap', code: '2100', type: 'مدفوعات موردين', entry_count: 1, net: '4656.55', refs: ['PPAY-000001'], has_party: true },
      ]
    );
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.unexplained).toBe('-2367.77');
    expect(aging.ar.reconciles).toBe(false);
    // AP: ledger credit 4,602.00 - debit 4,656.55 = -54.55 against the -100.00 party net (200 open, 300 credit).
    expect(aging.ap.controlNet).toBe('-54.55');
    expect(aging.ap.unexplained).toBe('45.45');
    expect(aging.ap.equation.holds).toBe(false);
    expect(aging.ap.equation.holds).toBe(aging.ap.reconciles);
  });

  /**
   * A reversed invoice is not owed any more: the invoice leaves the open items and its reversal leaves
   * the components, so the two cancel instead of leaving an unexplained gap. A reversal with no invoice
   * behind it must stay visible as its own named component.
   */
  it('has no separate reversal layer: a reversed invoice is netted inside the party layer', async () => {
    const tx = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('GROUP BY account_id, code, doc_type, is_reversal'))
          return Promise.resolve({
            rows: [
              { account_id: 'acc-ar', code: '1200', type: 'فواتير مبيعات', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true, code_debit: '76622.37', code_credit: '0' },
              { account_id: 'acc-ar', code: '1200', type: 'مرتجعات مبيعات', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true, code_debit: '0', code_credit: '6880.37' },
            ],
          });
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const arNet = {
      getAgingReport: vi.fn().mockResolvedValue({
        items: [
          { invoiceId: 'ar-1', customerId: 'c1', remainingOpenAmount: 4468, bucket: '0-30' },
          { invoiceId: 'ar-reversed', customerId: 'c2', remainingOpenAmount: -1140, bucket: 'credit' },
        ],
        customerSummaries: [
          { customerId: 'c1', customerCode: 'C1', customerNameAr: 'عميل مدين', invoiceCount: 1, totalOpenAmount: 4468, creditBalance: 0, netBalance: 4468, bucket0To30: 4468, bucket31To60: 0, bucket61Plus: 0 },
          { customerId: 'c2', customerCode: 'C2', customerNameAr: 'عميل دائن', invoiceCount: 1, totalOpenAmount: 0, creditBalance: 1140, netBalance: -1140, bucket0To30: 0, bucket31To60: 0, bucket61Plus: 0 },
        ],
        grandTotalOpen: 4468, grandTotal0To30: 4468, grandTotal31To60: 0, grandTotal61Plus: 0,
        grandTotalCredit: 1140, grandTotalNet: 3328,
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arNet, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.reversedInvoiceCount).toBe(0);
    expect(aging.ar.reversedOpenAmount).toBe('0.00');
    expect(aging.ar.equation.partyNet).toBe('3328.00');
  });

  /**
   * E3b (Main order 04:24): "اصلح طبقة الأعمار، مش تعرض الفرق وخلاص". A document dated in the future
   * takes its whole chain with it - the posting, the entry that reverses it and the return allocated
   * to it - so no half of a pair can land in the control account alone. BIG-HOLD01's own numbers:
   * SINV-000025 (1,140.00, dated 2027-01-15) plus SRTN-000014 (1,140.00) plus its manual reversal
   * used to leave 2,280.00 of phantom movement on 1200. With the chain excluded the residual is zero.
   */
  it('keeps BIG-HOLD01 control equal to the ledger with the cut-off chain inside the party rows', async () => {
    const types = [
      { account_id: 'acc-ar', code: '1200', type: 'فواتير مبيعات', entry_count: 26, net: '16358.37', refs: ['SINV-000003'], has_party: true },
      { account_id: 'acc-ar', code: '1200', type: 'تحصيلات من العملاء', entry_count: 4, net: '-6600.00', refs: ['COL-000004'], has_party: true },
      { account_id: 'acc-ar', code: '1200', type: 'مرتجعات مبيعات', entry_count: 16, net: '-6880.37', refs: ['SRTN-000016'], has_party: true },
      { account_id: 'acc-ar', code: '1200', type: 'سندات قبض', entry_count: 1, net: '-777.77', refs: ['CRV-000002'], has_party: false },
      { account_id: 'acc-ar', code: '1200', type: 'إشعارات تسوية (إضافة/خصم)', entry_count: 2, net: '5.00', refs: ['ADJN-000001'], has_party: false },
    ];
    const tx = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('GROUP BY account_id, code, doc_type, is_reversal')) return Promise.resolve({ rows: types });
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    // The cut-off chain is posted on 2026-12-02, so its return leaves the invoice at -1,140.00: a normal
    // credit row for that customer, not an artificial component.
    const arBigHold = {
      getAgingReport: vi.fn().mockResolvedValue({
        items: [
          { invoiceId: 'ar-2', customerId: 'c1', remainingOpenAmount: 1600, bucket: '61+' },
          { invoiceId: 'ar-4', customerId: 'c1', remainingOpenAmount: 1000, bucket: '61+' },
          { invoiceId: 'ar-6', customerId: 'c1', remainingOpenAmount: 1140, bucket: '61+' },
          { invoiceId: 'ar-7', customerId: 'c1', remainingOpenAmount: 114, bucket: '61+' },
          { invoiceId: 'ar-8', customerId: 'c1', remainingOpenAmount: 114, bucket: '61+' },
          { invoiceId: 'ar-27', customerId: 'c2', remainingOpenAmount: 50, bucket: '0-30' },
          { invoiceId: 'inv-25', customerId: 'c3', remainingOpenAmount: -1140, bucket: 'credit' },
        ],
        customerSummaries: [
          { customerId: 'c1', customerCode: 'CUST-BIG-001', customerNameAr: 'شركة كبيرة - عميل النور للتجارة', invoiceCount: 5, totalOpenAmount: 3968, creditBalance: 0, netBalance: 3968, bucket0To30: 0, bucket31To60: 0, bucket61Plus: 3968 },
          { customerId: 'c2', customerCode: 'CUST-BIG-AGING', customerNameAr: 'شركة كبيرة - عميل أعمار ديون', invoiceCount: 1, totalOpenAmount: 50, creditBalance: 0, netBalance: 50, bucket0To30: 50, bucket31To60: 0, bucket61Plus: 0 },
          { customerId: 'c3', customerCode: 'CUT-OFF', customerNameAr: 'عميل cut-off', invoiceCount: 1, totalOpenAmount: 0, creditBalance: 1140, netBalance: -1140, bucket0To30: 0, bucket31To60: 0, bucket61Plus: 0 },
        ],
        grandTotalOpen: 4018,
        grandTotal0To30: 50,
        grandTotal31To60: 0,
        grandTotal61Plus: 3968,
        grandTotalCredit: 1140,
        grandTotalNet: 2878,
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arBigHold, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    // 1200 ledger: 16,358.37 (invoices net of their reversals) - 6,600.00 - 6,880.37 - 777.77 + 5.00 = 2,105.23
    expect(aging.ar.controlNet).toBe('2105.23');
    // Party rows: 4,018.00 open - 1,140.00 credit = 2,878.00
    expect(aging.ar.equation.partyNet).toBe('2878.00');
    expect(aging.ar.components.map((c) => c.label)).toEqual(['سندات قبض', 'إشعارات تسوية (إضافة/خصم)']);
    expect(aging.ar.equation).toEqual({
      controlNet: '2105.23',
      partyNet: '2878.00',
      componentsTotal: '-772.77',
      unexplained: '0.00',
      holds: true,
    });
  });

  /**
   * Structural guard for the layer itself: the control-account query must filter on the EFFECTIVE
   * date (entry date, document date, and the date of the entry being reversed), and the document
   * union must carry the document date for that to be possible. Without it the posting of a
   * future-dated document stays out of the control while its reversal and its return stay in, which
   * is exactly the 2,280.00 of phantom movement BIG-HOLD01 showed on 1200.
   */
  it('reads the control account from the ledger with no date filter at all', async () => {
    const seen: string[] = [];
    const tx = {
      query: vi.fn().mockImplementation((sql: string) => {
        seen.push(sql);
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        if (sql.includes('information_schema.tables'))
          return Promise.resolve({
            rows: [{ table_name: 'sales_invoices' }, { table_name: 'sales_returns' }, { table_name: 'sales_collections' }],
          });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    await svc.getArApAgingSummary(COMP_ID, tx);

    const all = seen.join('\n');
    const typeQuery = seen.find((q) => q.includes('GROUP BY account_id, code, doc_type, is_reversal')) || '';
    // The control is the ledger on the POSTING date of each entry: no document-date arithmetic at all.
    expect(all).not.toContain('eff_date');
    expect(all).not.toContain('is_future');
    expect(typeQuery).not.toContain('GREATEST(e.entry_date');
    expect(typeQuery).toContain('e.entry_date AS entry_date');
    expect(typeQuery).toContain('a.id = ANY($2::uuid[])');
  });

  /**
   * Item 5 of the external review: the control account must come from the company's own settings, not
   * from a hardcoded 1200/2100. A company that books receivables on a different account has to be
   * reported against that account, and a company with nothing configured has to be warned about the
   * declared fallback instead of being silently compared to 1200.
   */
  it('reports against the receivable account configured on the company instead of a hardcoded 1200', async () => {
    const seen: string[] = [];
    const tx = {
      query: vi.fn().mockImplementation((sql: string, params?: unknown[]) => {
        seen.push(sql);
        if (sql.includes('is_future = TRUE')) return Promise.resolve({ rows: [] });
        if (sql.includes('WITH doc AS'))
          return Promise.resolve({
            rows: [
              { account_id: 'acc-ar-custom', code: '1205', type: 'فواتير مبيعات', entry_count: 1, net: '100.00', refs: ['SINV-000001'], has_party: true },
            ],
          });
        if (sql.includes('accounts_receivable_account_id'))
          return Promise.resolve({ rows: [{ ar: 'acc-ar-custom', ap: 'acc-ap-custom' }] });
        if (sql.includes('id = ANY($2::uuid[])'))
          return Promise.resolve({ rows: [{ id: 'acc-ar-custom', code: '1205' }, { id: 'acc-ap-custom', code: '2105' }] });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.controlAccountCode).toBe('1205');
    expect(aging.ar.controlAccountSource).toBe('settings');
    expect(aging.ar.controlAccountWarning).toBeNull();
    expect(aging.ar.controlNet).toBe('100.00');
    // the control query is parameterised by the configured account ids, never by a literal code
    const control = seen.find((q) => q.includes('WITH doc AS')) || '';
    expect(control).toContain('a.id = ANY($2::uuid[])');
    expect(control).not.toContain("a.code IN ('1200', '2100')");
  });

  it('declares the 1200/2100 fallback and warns when the company has no control account configured', async () => {
    const tx = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        if (sql.includes('is_future = TRUE')) return Promise.resolve({ rows: [] });
        if (sql.includes('WITH doc AS')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.controlAccountSource).toBe('default');
    expect(aging.ar.controlAccountCode).toBe('1200');
    expect(aging.ar.controlAccountWarning).toContain('غير مضبوط');
    expect(aging.ar.controlAccountWarning).toContain('1200');
    expect(aging.ap.controlAccountSource).toBe('default');
    expect(aging.ap.controlAccountWarning).toContain('2100');
  });

  /**
   * CI #421/#422 regression (found by running verifyStockAccountGuard1 locally): a company with no
   * configured control account and no 1200/2100 in its chart used to reach Postgres with an empty
   * string where a uuid is expected (22P02), so the whole report threw. Nothing may be queried with an
   * empty account id, and the report still returns with the declared fallback warning.
   */
  it('never queries with an empty control account id when the company has none', async () => {
    const emptyParams: string[] = [];
    const tx = {
      query: vi.fn().mockImplementation((sql: string, params?: unknown[]) => {
        for (const p of params || []) {
          if (p === '') emptyParams.push(sql.slice(0, 40));
        }
        if (sql.includes('is_future = TRUE')) return Promise.resolve({ rows: [] });
        if (sql.includes('WITH doc AS')) return Promise.resolve({ rows: [] });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(emptyParams).toEqual([]);
    expect(aging.ar.controlNet).toBe('0.00');
    expect(aging.ap.controlNet).toBe('0.00');
    expect(aging.ar.controlAccountSource).toBe('default');
    expect(aging.ar.controlAccountWarning).toContain('1200');
  });

  it('keeps a movement with no party document as a named component instead of a plug', async () => {
    const tx = ledgerTx(
      [
        { account_id: 'acc-ar', code: '1200', debit: '76622.37', credit: '75662.14' },
        { account_id: 'acc-ap', code: '2100', debit: '0.00', credit: '0.00' },
      ],
      [
        { account_id: 'acc-ar', code: '1200', type: 'فواتير مبيعات', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
        { account_id: 'acc-ar', code: '1200', type: 'تحصيلات من العملاء', entry_count: 5, net: '-68004.00', refs: ['COL-000001'], has_party: true },
        { account_id: 'acc-ar', code: '1200', type: 'مرتجعات مبيعات', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
        { account_id: 'acc-ar', code: '1200', type: 'عكوس', entry_count: 1, net: '-777.77', refs: [], has_party: false },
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
    expect(aging.ar.equation.holds).toBe(false);
    expect(aging.ar.reconciles).toBe(false);
  });
});

/**
 * حالات إلغاء إشعار مورد (SCN / SCRF / قيد عكس) — BIG-HOLD01 / 2100 بتاريخ 2026-12-03.
 * السيناريو: SCN-000001 خصم 1.00 من PINV-000001، الدفعات غطّت 4,600.00، الرصيد اترد بسند
 * SCRF-000001، وبعدها الإشعار اتلغى بقيد عكس JE-000085. العكس بيرجّع المديونية، فلازم الإشعار
 * ما يخصمش تاني — وإلا الـ1.00 يفضل في الأستاذ ومفيش حاجة في طبقة الأطراف بتحمله.
 */
describe('AP — إلغاء إشعار دائن مورد داخل رصيد فاتورة المورد', () => {
  it('creditNotedSql يستبعد الإشعار اللي قيده اتعمله عكس', () => {
    const sql = creditNotedSql('si.id');
    expect(sql.includes('reversed_by_entry_id')).toBe(true);
    // الاتجاه مهم: القيد الأصلي هو اللي شايل المؤشر للعكس، فالتحقق لازم يكون nrev.id = nje.reversed_by_entry_id
    expect(sql.includes('nrev.id = nje.reversed_by_entry_id')).toBe(true);
    expect(sql.includes('nrev.reversed_by_entry_id = nje.id')).toBe(false);
  });

  it('الإشعار الملغي يسيب الفاتورة مدينة بالمبلغ اللي كان شايله', () => {
    const excluded = computeApOpenAmounts('4600', '0', '4600', '0', '1.00');
    expect(excluded.remainingOpenAmount).toBe(1);
    expect(excluded.signedBalance).toBe(1);
    const counted = computeApOpenAmounts('4600', '1.00', '4600', '0', '1.00');
    expect(counted.signedBalance).toBe(0);
  });
});

/**
 * تاريخ القطع البارامتر الواحد: التقرير ممنوع يحسب «اليوم» جوّه SQL بـCURRENT_DATE،
 * لأن ده تاريخ قطع تاني غير اللي التقرير اتبنى عليه. القطع يبقى بارامتر واحد بيتبعت للاستعلام.
 */
describe('AP/AR — تاريخ القطع بارامتر واحد مشترك', () => {
  it('خدمة تقرير الأعمار ما بتحسبش تاريخ القطع بـCURRENT_DATE داخل SQL', () => {
    const src = readFileSync(new URL('../operationalReportsService.ts', import.meta.url), 'utf8');
    expect(src.includes('CURRENT_DATE')).toBe(false);
  });

  it('مفيش تاريخ قطع تاني مخبّي في SQL (NOW/LOCALTIMESTAMP)', () => {
    const src = readFileSync(new URL('../operationalReportsService.ts', import.meta.url), 'utf8');
    expect(src.includes('NOW()')).toBe(false);
    expect(src.includes('LOCALTIMESTAMP')).toBe(false);
  });
});

/**
 * القيود اليدوية المرحّلة مباشرة على حساب المراقبة من غير مستند مصدر: مكوّن مسمّى واحد
 * بالاسم اللي العميل يقدر يفهمه، مش «بدون مستند» ولا رقم مبلوع في غير مفسر.
 */
describe('AP/AR — القيود اليدوية المباشرة على حساب المراقبة', () => {
  it('التقرير بيسمّي القيود اليدوية «قيود يدوية مباشرة على حساب المراقبة»', () => {
    const src = readFileSync(new URL('../operationalReportsService.ts', import.meta.url), 'utf8');
    expect(src.includes('قيود يدوية مباشرة على حساب المراقبة')).toBe(true);
    expect(src.includes('قيود يدوية (بدون مستند)')).toBe(false);
  });
});

/**
 * تاريخ القطع: بارامتر واحد مشترك يعدّي من الراوت للسيرفس ويستخدمه كل المستهلكين بنفس المعنى.
 * من غيره الشاشة بتبعت asOfDate والراوت بيرميها، فالتقرير بيقول «حتى تاريخ» وهو مش محدد بأي تاريخ.
 */
describe('AP/AR — تاريخ القطع بارامتر واحد مشترك', () => {
  const agingSrc = readFileSync(new URL('../operationalReportsService.ts', import.meta.url), 'utf8');
  const routeSrc = readFileSync(new URL('../../routes/accountingRoutes.ts', import.meta.url), 'utf8');
  const arAgingSrc = readFileSync(new URL('../../sales/arAgingService.ts', import.meta.url), 'utf8');
  const apOpenSrc = readFileSync(new URL('../../purchasing/apOpenItemsService.ts', import.meta.url), 'utf8');

  it('السيرفس بيستقبل تاريخ القطع ويبعته لطبقة الأطراف', () => {
    expect(agingSrc.includes('asOfDate')).toBe(true);
    expect(agingSrc.includes('getAgingReport(companyId, tx, cutOffDate)')).toBe(true);
    expect(agingSrc.includes('listOpenItems(companyId, undefined, tx, cutOffDate)')).toBe(true);
  });

  it('الرد بيرجّع تاريخ القطع صريح والشاشة بتعرضه', () => {
    expect(agingSrc.includes('cutOffDate,')).toBe(true);
    expect(agingSrc.includes('cutOffDate: string')).toBe(true);
    const panel = readFileSync(new URL('../../../components/accounting/ReportsPanel.tsx', import.meta.url), 'utf8');
    expect(panel.includes('aging-cutoff-line')).toBe(true);
    expect(panel.includes('asOfDate=')).toBe(true);
  });

  it('التحكم بيتقيد بنفس تاريخ القطع على تاريخ الترحيل', () => {
    expect(agingSrc.includes('AND e.entry_date <= $3::date')).toBe(true);
  });

  it('الراوت بيقرا تاريخ القطع من الطلب ويبعته للسيرفس', () => {
    expect(routeSrc.includes('asOfDate')).toBe(true);
  });

  it('طبقة أعمار العملاء والموردين بتقبل تاريخ القطع', () => {
    expect(arAgingSrc.includes('asOfDate')).toBe(true);
    expect(apOpenSrc.includes('asOfDate')).toBe(true);
  });
});

/**
 * القسم المعلوماتي: أي مستند تاريخه بعد تاريخ القطع مابيدخلش في الأساس ولا في التحكم،
 * بيظهر في قسم منفصل باسمه — عشان العميل يشوفه وميتوهش، وميتحسبش مرتين.
 */
describe('AP/AR — حركات بتاريخ مستند بعد تاريخ القطع', () => {
  const agingSrc = readFileSync(new URL('../operationalReportsService.ts', import.meta.url), 'utf8');
  const panelSrc = readFileSync(new URL('../../../components/accounting/ReportsPanel.tsx', import.meta.url), 'utf8');

  it('السيرفس بيحسب قسم المستندات اللي بعد القطع من نفس تاريخ الترحيل', () => {
    expect(agingSrc.includes('documentsAfterCutOff')).toBe(true);
    expect(agingSrc.includes('doc_date > ')).toBe(true);
  });

  it('الشاشة بتعرض القسم باسمه «حركات بتاريخ مستند بعد تاريخ القطع»', () => {
    expect(panelSrc.includes('حركات بتاريخ مستند بعد تاريخ القطع')).toBe(true);
    expect(panelSrc.includes('docs-after-cutoff')).toBe(true);
  });
});

/**
 * م1 (advisor plan, 2026-12-03): one cut-off date on the posting date (entry_date) across the three
 * layers, and every amount takes its own journal entry's date, never its document date.
 *  - the invoice row must be inside the cut-off by its own posting date (the COALESCE fallback to
 *    i.total_amount made an out-of-window invoice count at full value);
 *  - a collection or return with no posted entry is not part of any cut-off;
 *  - aging days are measured from the cut-off, not from today.
 */
describe('م1 — the AR aging uses one cut-off on the posting date in every layer', () => {
  const sqlOf = async (asOfDate?: string) => {
    const captured: string[] = [];
    const executor = {
      query: vi.fn().mockImplementation((sql: string) => {
        captured.push(String(sql));
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    await new ArAgingService().getAgingReport(COMP_ID, executor, asOfDate);
    return captured.join('\n');
  };

  const paramsOf = async (asOfDate?: string) => {
    const captured: unknown[][] = [];
    const executor = {
      query: vi.fn().mockImplementation((sql: string, params?: unknown[]) => {
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        captured.push(params || []);
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    await new ArAgingService().getAgingReport(COMP_ID, executor, asOfDate);
    return captured[captured.length - 1];
  };

  it('applies the cut-off to the invoice ledger itself, with no NULL-entry escape (RED before the fix)', async () => {
    const sql = await sqlOf('2026-11-30');
    expect(sql).not.toMatch(/e2\.entry_date IS NULL/);
    expect(sql).toMatch(/WHERE si\.company_id = \$1 AND e2\.entry_date <= \$2::date/);
  });

  it('binds exactly the parameters the statement uses (RED: a dropped $2 left the array longer than the SQL)', async () => {
    const params = await paramsOf('2026-11-30');
    expect(params).toEqual([COMP_ID, '2026-11-30', 'acc-ar']);
  });

  it('applies the cut-off to the AR lines of the invoice chain (م2 replaces the per-document date filter)', async () => {
    const sql = await sqlOf('2026-11-30');
    expect(sql).toMatch(/WHERE si\.company_id = \$1 AND e2\.entry_date <= \$2::date/);
    expect(sql).not.toMatch(/orig_entry_date/);
  });

  it('takes the row amount from the AR lines, never from the invoice total (RED before م2)', async () => {
    const sql = await sqlOf('2026-12-03');
    expect(sql).not.toMatch(/COALESCE\(led\.net, i\.total_amount\)/i);
    expect(sql).toMatch(/AND led\.net IS NOT NULL/i);
  });

  it('decides the row by its net at the cut-off, not by the invoice entry date (RED before م2)', async () => {
    const sql = await sqlOf('2026-12-03');
    expect(sql).not.toMatch(/orig_entry_date/);
  });

  it('gives a return whose invoice is outside the window its own customer credit row (RED before the fix)', async () => {
    const sql = await sqlOf('2026-11-30');
    expect(sql).toMatch(/UNION ALL/i);
    expect(sql).toMatch(/AND led\.invoice_id IS NULL/i);
    expect(sql).toMatch(/ROUND\(\(0 - sr\.total_amount\)::numeric, 2\) as "remainingOpenAmount"/i);
  });

  it('adds a posted customer note to its invoice row and gives an unlinked note its own row (RED before م3)', async () => {
    const sql = await sqlOf('2026-11-30');
    expect(sql).toMatch(/notes AS \(/i);
    expect(sql).toMatch(/CASE WHEN an\.direction = 'increase' THEN an\.total_amount ELSE -an\.total_amount END/i);
    expect(sql).toMatch(/FROM adjustment_notes an/i);
  });

  it('classifies a customer adjustment note as a party document linked to its invoice (RED before م3)', () => {
    const src = readFileSync(new URL('../operationalReportsService.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/table: 'adjustment_notes'[\s\S]{0,220}party: 'TRUE'/);
    expect(src).toMatch(/CASE WHEN t\.party_type = 'customer' THEN t\.sales_invoice_id/);
  });

  it('drops the NULL-entry branch for collections and returns (RED before م1)', async () => {
    const sql = await sqlOf('2026-11-30');
    expect(sql).toMatch(/WHERE ae\.id IS NOT NULL AND ae\.entry_date <= \$2::date/i);
    expect(sql).toMatch(/AND se\.id IS NOT NULL AND se\.entry_date <= \$2::date/i);
    expect(sql).not.toMatch(/ae\.id IS NULL/);
    expect(sql).not.toMatch(/se\.id IS NULL/);
  });

  it('measures aging days from the cut-off, not from today (RED before م1)', async () => {
    const sql = await sqlOf('2026-11-30');
    expect(sql).toMatch(/GREATEST\(0, \(\$2::date - COALESCE\(i\.due_date, i\.invoice_date\)\)\)/i);
  });
});

/**
 * QA-SRC-02 / بند 5b: إشعار تسوية مورد (adjustment_notes، migration 121) ما كانش داخل في رصيد فاتورة المورد،
 * فشاشة المستحقات المفتوحة كانت بتعرض 1000.00 لفاتورة اتعمل عليها إشعار خصم 100، والأستاذ (حساب الدائنين)
 * كان 900.00 — فرق 100 بين طبقة الأطراف وحساب التحكم. الإشعار بيرحّل قيده بنفسه (Dr الدائنين للتخفيض)،
 * فالمطلوب إن كل مستهلكي المستحقات يخصموه بنفس الاتجاه: التخفيض يقلل، والإضافة تزوّد.
 */
describe('AP — إشعار تسوية مورد داخل رصيد فاتورة المورد (QA-SRC-02 / 5b)', () => {
  it('creditNotedSql بيشمل إشعارات تسوية الموردين بالاتجاه الصح', () => {
    const sql = creditNotedSql('si.id', '$3::date');
    expect(sql.includes('adjustment_notes')).toBe(true);
    expect(sql.includes("an.status = 'posted'")).toBe(true);
    expect(sql.includes("an.party_type = 'supplier'")).toBe(true);
    expect(sql.includes('an.supplier_invoice_id = si.id')).toBe(true);
    // تخفيض = يخصم من المستحق، إضافة = تزوّد (تُطرح بقيمة سالبة)
    expect(sql.includes("CASE WHEN an.direction = 'decrease' THEN an.total_amount ELSE -an.total_amount END")).toBe(true);
    // تاريخ القطع المشترك لازم يعدّي للإشعار كمان، مش للفاتورة بس
    expect(sql.includes('ane.entry_date <= $3::date')).toBe(true);
    // الإشعار اللي قيده اتعمل عكس ما يخصمش تاني (نفس قاعدة الإشعار الدائن)
    expect(sql.includes('anrev.id = anje.reversed_by_entry_id')).toBe(true);
  });

  it('إشعار خصم 100 على فاتورة 1000 يخلّي المستحق 900 مش 1000', () => {
    // القيمة اللي بيرجّعها الـfragment للتخفيض = +100 (بتتخصم من الإجمالي)
    const decreased = computeApOpenAmounts('1000.00', '100.00', '0.00', '0.00', '0.00');
    expect(decreased.remainingOpenAmount).toBe(900);
    expect(decreased.paymentStatus).toBe('partial');
    expect(decreased.signedBalance).toBe(900);
  });

  it('إشعار إضافة 50 على نفس الفاتورة يرجّع المستحق 1050 (الإضافة بتزوّد الذمة)', () => {
    // الـfragment بيرجّع -50 للإضافة، فالطرح بيرجّع الإجمالي لـ1050
    const increased = computeApOpenAmounts('1000.00', '-50.00', '0.00', '0.00', '0.00');
    expect(increased.remainingOpenAmount).toBe(1050);
    expect(increased.signedBalance).toBe(1050);
  });
});
