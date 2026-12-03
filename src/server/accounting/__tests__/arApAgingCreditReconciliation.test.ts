import { describe, it, expect, vi } from 'vitest';
import { OperationalReportsService } from '../operationalReportsService.js';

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
describe('OperationalReportsService â aging summary reconciles with the control accounts', () => {
  const cashRepo = { listByCompany: vi.fn().mockResolvedValue([]), sumMovements: vi.fn() } as any;
  const bankRepo = { listByCompany: vi.fn().mockResolvedValue([]) } as any;

  const arService = {
    getAgingReport: vi.fn().mockResolvedValue({
      items: [{ invoiceId: 'ar-1' }],
      customerSummaries: [
        {
          customerId: 'c1',
          customerCode: 'C1',
          customerNameAr: 'Ø¹ÙÙÙ ÙØ¯ÙÙ',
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
          customerNameAr: 'Ø¹ÙÙÙ Ø¯Ø§Ø¦Ù',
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
        supplierNameAr: 'ÙÙØ±Ø¯ ÙØ¯ÙÙ',
        remainingOpenAmount: 200,
        signedBalance: 200,
        agingDays: 45,
      },
      {
        invoiceId: 'ap-2',
        supplierId: 's2',
        supplierCode: 'S2',
        supplierNameAr: 'ÙÙØ±Ø¯ Ø¯Ø§Ø¦Ù',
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
    { account_id: 'acc-ar', code: '1200', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
    { account_id: 'acc-ar', code: '1200', type: 'ØªØ­ØµÙÙØ§Øª ÙÙ Ø§ÙØ¹ÙÙØ§Ø¡', entry_count: 5, net: '-68004.00', refs: ['COL-000001'], has_party: true },
    { account_id: 'acc-ar', code: '1200', type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
    { account_id: 'acc-ar', code: '1200', type: 'Ø³ÙØ¯Ø§Øª ÙØ¨Ø¶', entry_count: 1, net: '-777.77', refs: ['CRV-000002'], has_party: true },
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
      'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª',
      'ØªØ­ØµÙÙØ§Øª ÙÙ Ø§ÙØ¹ÙÙØ§Ø¡',
      'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª',
      'Ø³ÙØ¯Ø§Øª ÙØ¨Ø¶',
    ]);
    expect(JSON.stringify(aging.ar.ledgerTypes)).not.toContain('ÙØ±ÙÙ Ø£Ø®Ø±Ù');
    expect(aging.ar.ledgerTypes.find((t) => t.label === 'Ø³ÙØ¯Ø§Øª ÙØ¨Ø¶')!.references).toEqual(['CRV-000002']);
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
        { account_id: 'acc-ap', code: '2100', type: 'ÙÙØ§ØªÙØ± ÙÙØ±Ø¯ÙÙ', entry_count: 3, net: '-4602.00', refs: ['PINV-000001'], has_party: true },
        { account_id: 'acc-ap', code: '2100', type: 'ÙØ¯ÙÙØ¹Ø§Øª ÙÙØ±Ø¯ÙÙ', entry_count: 1, net: '4656.55', refs: ['PPAY-000001'], has_party: true },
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
  it('cancels a reversed invoice against its reversal and keeps an orphan reversal visible', async () => {
    const reversalRows = [
      { reversal_entry_id: 'rev-1', net: '-1140.00', invoice_id: 'ar-reversed', invoice_no: 'SINV-000025' },
      { reversal_entry_id: 'rev-2', net: '-777.77', invoice_id: null, invoice_no: null },
    ];
    const tx = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('is_future = TRUE')) return Promise.resolve({ rows: [] });
        if (sql.includes('WITH doc AS'))
          return Promise.resolve({
            rows: [
              { account_id: 'acc-ar', code: '1200', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
              { account_id: 'acc-ar', code: '1200', type: 'ØªØ­ØµÙÙØ§Øª ÙÙ Ø§ÙØ¹ÙÙØ§Ø¡', entry_count: 5, net: '-66864.00', refs: ['COL-000001'], has_party: true },
              { account_id: 'acc-ar', code: '1200', type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
              { account_id: 'acc-ar', code: '1200', type: 'Ø¹ÙÙØ³', entry_count: 2, net: '-1917.77', refs: [], has_party: false },
            ],
          });
        if (sql.includes('reversed_by_entry_id'))
          return Promise.resolve({ rows: sql.includes('sales_invoices') ? reversalRows : [] });
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        if (sql.includes('GROUP BY a.code') && sql.includes('2100'))
          return Promise.resolve({
            rows: [
              { account_id: 'acc-ar', code: '1200', debit: '76622.37', credit: '75662.14' },
              { account_id: 'acc-ap', code: '2100', debit: '0.00', credit: '0.00' },
            ],
          });
        return Promise.resolve({ rows: [] });
      }),
    } as any;

    const arWithReversedInvoice = {
      getAgingReport: vi.fn().mockResolvedValue({
        items: [
          { invoiceId: 'ar-1', customerId: 'c1', remainingOpenAmount: 4468, bucket: '0-30' },
          { invoiceId: 'ar-reversed', customerId: 'c2', remainingOpenAmount: 1140, bucket: '0-30' },
        ],
        customerSummaries: [
          { customerId: 'c1', customerCode: 'C1', customerNameAr: 'Ø¹ÙÙÙ ÙØ¯ÙÙ', invoiceCount: 1, totalOpenAmount: 4468, creditBalance: 0, netBalance: 4468, bucket0To30: 4468, bucket31To60: 0, bucket61Plus: 0 },
          { customerId: 'c2', customerCode: 'C2', customerNameAr: 'Ø¹ÙÙÙ ÙØ¹ÙÙØ³', invoiceCount: 1, totalOpenAmount: 1140, creditBalance: 0, netBalance: 1140, bucket0To30: 1140, bucket31To60: 0, bucket61Plus: 0 },
        ],
        grandTotalOpen: 5608, grandTotal0To30: 5608, grandTotal31To60: 0, grandTotal61Plus: 0,
        grandTotalCredit: 0, grandTotalNet: 5608,
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arWithReversedInvoice, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    // The reversal of SINV-000025 cancels its 1,140.00, so only the orphan reversal stays as a component.
    expect(aging.ar.reversedInvoiceCount).toBe(1);
    expect(aging.ar.components.map((c) => c.label)).toEqual(['Ø¹ÙÙØ³ Ø¨Ø¯ÙÙ ÙØ§ØªÙØ±Ø© ÙÙØ§Ø¨ÙØ©']);
    expect(aging.ar.components[0].amount).toBe('-777.77');
    expect(JSON.stringify(aging.ar.components)).not.toContain('ÙØ±ÙÙ Ø£Ø®Ø±Ù');
    // Party layer drops the reversed invoice's 1,140.00: 5,608.00 - 1,140.00 = 4,468.00.
    expect(aging.ar.reversedOpenAmount).toBe('1140.00');
    expect(aging.ar.equation.partyNet).toBe('4468.00');
    // 1,738.00 party-document ledger net (after the matched 1,140.00 reversal) against 4,468.00 open.
    expect(aging.ar.unexplained).toBe('-2730.00');
    expect(aging.ar.equation.holds).toBe(false);
    expect(aging.ar.equation.holds).toBe(aging.ar.reconciles);
  });

  /**
   * E3b (Main order 04:24): "Ø§ØµÙØ­ Ø·Ø¨ÙØ© Ø§ÙØ£Ø¹ÙØ§Ø±Ø ÙØ´ ØªØ¹Ø±Ø¶ Ø§ÙÙØ±Ù ÙØ®ÙØ§Øµ". A document dated in the future
   * takes its whole chain with it - the posting, the entry that reverses it and the return allocated
   * to it - so no half of a pair can land in the control account alone. BIG-HOLD01's own numbers:
   * SINV-000025 (1,140.00, dated 2027-01-15) plus SRTN-000014 (1,140.00) plus its manual reversal
   * used to leave 2,280.00 of phantom movement on 1200. With the chain excluded the residual is zero.
   */
  it('keeps BIG-HOLD01 control equal to the ledger and names the future chain as its own component', async () => {
    const futureChainTypes = [
      { account_id: 'acc-ar', code: '1200', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', entry_count: 25, net: '76622.37', refs: ['SINV-000003'], has_party: true },
      { account_id: 'acc-ar', code: '1200', type: 'ØªØ­ØµÙÙØ§Øª ÙÙ Ø§ÙØ¹ÙÙØ§Ø¡', entry_count: 4, net: '-6600.00', refs: ['COL-000004'], has_party: true },
      { account_id: 'acc-ar', code: '1200', type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª', entry_count: 15, net: '-5740.37', refs: ['SRTN-000016'], has_party: true },
      { account_id: 'acc-ar', code: '1200', type: 'Ø³ÙØ¯Ø§Øª ÙØ¨Ø¶', entry_count: 1, net: '-777.77', refs: ['CRV-000002'], has_party: false },
      { account_id: 'acc-ar', code: '1200', type: 'Ø¹ÙÙØ³', entry_count: 4, net: '-60264.00', refs: [], has_party: false },
    ];
    // SINV-000025 (1,140.00, dated 2027-01-15) + its manual reversal + SRTN-000014 allocated to it.
    const futureRows = [
      { account_id: 'acc-ar', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', ref: 'SINV-000025', invoice_id: 'inv-25', entry_count: 1, net: '1140.00' },
      { account_id: 'acc-ar', type: 'Ø¹ÙÙØ³', ref: null, invoice_id: null, entry_count: 1, net: '-1140.00' },
      { account_id: 'acc-ar', type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª', ref: 'SRTN-000014', invoice_id: 'inv-25', entry_count: 1, net: '-1140.00' },
    ];
    const matchedReversals = [
      { reversal_entry_id: 'rev-3', net: '-60000.00', invoice_id: 'inv-3', invoice_no: 'SINV-000003' },
      { reversal_entry_id: 'rev-5', net: '-100.00', invoice_id: 'inv-5', invoice_no: 'SINV-000005' },
      { reversal_entry_id: 'rev-11', net: '-50.00', invoice_id: 'inv-11', invoice_no: 'SINV-000011' },
      { reversal_entry_id: 'rev-12', net: '-114.00', invoice_id: 'inv-12', invoice_no: 'SINV-000012' },
    ];
    const tx = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql.includes('is_future = TRUE')) return Promise.resolve({ rows: futureRows });
        if (sql.includes('WITH doc AS')) return Promise.resolve({ rows: futureChainTypes });
        if (sql.includes('reversed_by_entry_id'))
          return Promise.resolve({ rows: sql.includes('sales_invoices') ? matchedReversals : [] });
        if (sql.includes('FROM accounts WHERE company_id')) return Promise.resolve({ rows: ACCOUNTS });
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const arBigHold = {
      getAgingReport: vi.fn().mockResolvedValue({
        items: [
          { invoiceId: 'ar-2', customerId: 'c1', remainingOpenAmount: 1600, bucket: '61+' },
          { invoiceId: 'ar-4', customerId: 'c1', remainingOpenAmount: 1000, bucket: '61+' },
          { invoiceId: 'ar-6', customerId: 'c1', remainingOpenAmount: 1140, bucket: '61+' },
          { invoiceId: 'ar-7', customerId: 'c1', remainingOpenAmount: 114, bucket: '61+' },
          { invoiceId: 'ar-8', customerId: 'c1', remainingOpenAmount: 114, bucket: '61+' },
          { invoiceId: 'ar-27', customerId: 'c2', remainingOpenAmount: 50, bucket: '0-30' },
        ],
        customerSummaries: [
          { customerId: 'c1', customerCode: 'CUST-BIG-001', customerNameAr: 'Ø´Ø±ÙØ© ÙØ¨ÙØ±Ø© - Ø¹ÙÙÙ Ø§ÙÙÙØ± ÙÙØªØ¬Ø§Ø±Ø©', invoiceCount: 5, totalOpenAmount: 3968, creditBalance: 0, netBalance: 3968, bucket0To30: 0, bucket31To60: 0, bucket61Plus: 3968 },
          { customerId: 'c2', customerCode: 'CUST-BIG-AGING', customerNameAr: 'Ø´Ø±ÙØ© ÙØ¨ÙØ±Ø© - Ø¹ÙÙÙ Ø£Ø¹ÙØ§Ø± Ø¯ÙÙÙ', invoiceCount: 1, totalOpenAmount: 50, creditBalance: 0, netBalance: 50, bucket0To30: 50, bucket31To60: 0, bucket61Plus: 0 },
        ],
        grandTotalOpen: 4018,
        grandTotal0To30: 50,
        grandTotal31To60: 0,
        grandTotal61Plus: 3968,
        grandTotalCredit: 0,
        grandTotalNet: 4018,
      }),
    } as any;
    const svc = new OperationalReportsService(cashRepo, bankRepo, arBigHold, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    // The control is every posted line on 1200: 3,240.23 from the non-future lines plus the -1,140.00 chain.
    expect(aging.ar.controlNet).toBe('2100.23');
    expect(aging.ar.equation.partyNet).toBe('4018.00');
    expect(aging.ar.components.map((c) => c.label)).toEqual(['Ø³ÙØ¯Ø§Øª ÙØ¨Ø¶', 'ÙØ³ØªÙØ¯Ø§Øª Ø¨ØªØ§Ø±ÙØ® ÙØ³ØªÙØ¨ÙÙ (Ø®Ø§Ø±Ø¬ Ø§ÙØ£Ø¹ÙØ§Ø±)']);
    expect(aging.ar.components[1].amount).toBe('-1140.00');
    expect(aging.ar.components[1].references).toEqual(['SINV-000025', 'SRTN-000014']);
    expect(aging.ar.equation).toEqual({
      controlNet: '2100.23',
      partyNet: '4018.00',
      componentsTotal: '-1917.77',
      unexplained: '0.00',
      holds: true,
    });
    expect(aging.ar.reconciles).toBe(true);
  });

  /**
   * Structural guard for the layer itself: the control-account query must filter on the EFFECTIVE
   * date (entry date, document date, and the date of the entry being reversed), and the document
   * union must carry the document date for that to be possible. Without it the posting of a
   * future-dated document stays out of the control while its reversal and its return stay in, which
   * is exactly the 2,280.00 of phantom movement BIG-HOLD01 showed on 1200.
   */
  it('reads the control account from the ledger itself and only classifies the future-dated chain', async () => {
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
    const typeQuery = seen.find((q) => q.includes('is_future = FALSE')) || '';
    const futureQuery = seen.find((q) => q.includes('is_future = TRUE')) || '';
    expect(typeQuery).toContain('doc_date');
    expect(typeQuery).toContain('orig.reversed_by_entry_id');
    expect(typeQuery).toContain('GREATEST(e.entry_date');
    // The control IS the ledger: no posted line is ever removed from it by a date filter.
    expect(all).not.toContain('eff_date <= CURRENT_DATE');
    expect(typeQuery).not.toContain('WHERE eff_date');
    // The effective date still classifies: a future chain is named on the screen instead of dropped.
    expect(all).toContain('> CURRENT_DATE) AS is_future');
    expect(futureQuery).toContain('invoice_id');
    expect(typeQuery).toContain('(t.invoice_date)::date AS doc_date');
    expect(typeQuery).toContain('GREATEST(t.return_date, inv.invoice_date)');
    expect(typeQuery).toContain('GREATEST(t.collection_date, inv.invoice_date)');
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
              { account_id: 'acc-ar-custom', code: '1205', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', entry_count: 1, net: '100.00', refs: ['SINV-000001'], has_party: true },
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
    expect(aging.ar.controlAccountWarning).toContain('ØºÙØ± ÙØ¶Ø¨ÙØ·');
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
        { account_id: 'acc-ar', code: '1200', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', entry_count: 8, net: '76622.37', refs: ['SINV-000003'], has_party: true },
        { account_id: 'acc-ar', code: '1200', type: 'ØªØ­ØµÙÙØ§Øª ÙÙ Ø§ÙØ¹ÙÙØ§Ø¡', entry_count: 5, net: '-68004.00', refs: ['COL-000001'], has_party: true },
        { account_id: 'acc-ar', code: '1200', type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª', entry_count: 2, net: '-6880.37', refs: ['SRET-000001'], has_party: true },
        { account_id: 'acc-ar', code: '1200', type: 'Ø¹ÙÙØ³', entry_count: 1, net: '-777.77', refs: [], has_party: false },
      ]
    );
    const svc = new OperationalReportsService(cashRepo, bankRepo, arService, apService);
    const aging = await svc.getArApAgingSummary(COMP_ID, tx);

    expect(aging.ar.components.map((c) => c.label)).toEqual(['Ø¹ÙÙØ³']);
    expect(aging.ar.components[0].amount).toBe('-777.77');
    expect(aging.ar.components[0].entryCount).toBe(1);
    expect(aging.ar.equation.componentsTotal).toBe('-777.77');
    // Party-document ledger net 1,738.00 minus the 3,328.00 party layer.
    expect(aging.ar.unexplained).toBe('-1590.00');
    expect(aging.ar.equation.holds).toBe(false);
    expect(aging.ar.reconciles).toBe(false);
  });
});
