import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { CashRegisterRepository, defaultCashRegisterRepository } from '../cash/cashRegisterRepository.js';
import { BankAccountRepository, defaultBankAccountRepository } from '../banking/bankAccountRepository.js';
import { ArAgingService, defaultArAgingService } from '../sales/arAgingService.js';
import { ApOpenItemsService, defaultApOpenItemsService } from '../purchasing/apOpenItemsService.js';
import { ValidationError } from '../http/errors.js';
import { toMinorUnits, fromMinorUnits } from '../lib/numeric.js';
import { defaultGlMappingService } from './glMappingService.js';

export interface CashSummaryRegisterItem {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
  openingBalance: string;
  totalIn: string;
  totalOut: string;
  currentBalance: string;
}

export interface CashSummaryBankItem {
  id: string;
  code: string;
  nameAr: string;
  bankName: string;
  currencyCode: string;
  isActive: boolean;
  openingBalance: string;
  bookBalance: string;
  unmatchedStatementCount: number;
  lastReconciledAt: string | null;
}

export interface OpsCashBankSummary {
  registers: CashSummaryRegisterItem[];
  banks: CashSummaryBankItem[];
  openCustodiesCount: number;
  totalOpenCustodyAmount: string;
  totalCashBalance: string;
  totalBankBalance: string;
  totalLiquidityPosition: string;
}

export interface OpsApSupplierSummary {
  supplierId: string;
  supplierCode: string;
  supplierNameAr: string;
  invoiceCount: number;
  totalOpenAmount: string;
  creditBalance: string;
  netBalance: string;
  bucket0To30: string;
  bucket31To60: string;
  bucket61Plus: string;
}

/** One operation type found on a control account, resolved from the document that posted it. */
export interface OpsControlLedgerType {
  label: string;
  entryCount: number;
  amount: string;
  references: string[];
  /** True when the posting belongs to a customer or supplier document, so it is already in the party layer. */
  hasParty: boolean;
}

/**
 * controlNet = partyNet + componentsTotal + unexplained. `unexplained` is defined as the residual of
 * that equation, so the arithmetic is an identity; `holds` therefore answers one question only - is
 * the residual zero - and it is always equal to `reconciles`.
 */
export interface OpsControlReconciliation {
  controlNet: string;
  partyNet: string;
  componentsTotal: string;
  unexplained: string;
  holds: boolean;
}

export interface OpsArApAgingSummary {
  ar: {
    openInvoiceCount: number;
    customerCount: number;
    totalOpen: string;
    /** Customer credit balances (advance / over-collection), positive. */
    totalCredit: string;
    /** totalOpen minus totalCredit: what the invoice layer says is outstanding. */
    totalNet: string;
    bucket0To30: string;
    bucket31To60: string;
    bucket61Plus: string;
    /** Control account code this section reconciles to (from the company settings, not hardcoded). */
    controlAccountCode: string;
    /** Where that account came from: the GL mapping, the company settings, or the legacy default. */
    controlAccountSource: 'gl_mapping' | 'settings' | 'default';
    /** Arabic warning when the company has no account configured and the report fell back to a default. */
    controlAccountWarning: string | null;
    controlDebit: string;
    controlCredit: string;
    /** Ledger net of the control account (debit minus credit) as of the report date. */
    controlNet: string;
    /** Residual of the equation: controlNet - partyNet - componentsTotal. Never a number chosen to close it. */
    unexplained: string;
    /** True only when the residual is zero. Same flag as equation.holds: the report fails loudly otherwise. */
    reconciles: boolean;
    /** Explicit equation: controlNet = partyNet + componentsTotal + unexplained. */
    equation: OpsControlReconciliation;
    /** Every movement on the control account, grouped by the document type that posted it. */
    ledgerTypes: OpsControlLedgerType[];
    /** Ledger net carried by the types that belong to a customer or supplier document. */
    partyLedgerNet: string;
    /** Types with no party document behind them: the reconciling components. */
    components: OpsControlLedgerType[];
    /** How many documents on this side are reversed, and how much open amount that removed. */
    reversedInvoiceCount: number;
    reversedOpenAmount: string;
    customers: Array<{
      customerId: string;
      customerCode: string;
      customerNameAr: string;
      invoiceCount: number;
      totalOpenAmount: string;
      creditBalance: string;
      netBalance: string;
      bucket0To30: string;
      bucket31To60: string;
      bucket61Plus: string;
    }>;
  };
  ap: {
    openInvoiceCount: number;
    supplierCount: number;
    totalOpen: string;
    /** Supplier credit balances we hold (paid/credited more than invoiced), positive. */
    totalCredit: string;
    /** totalOpen minus totalCredit: what the invoice layer says is outstanding. */
    totalNet: string;
    bucket0To30: string;
    bucket31To60: string;
    bucket61Plus: string;
    /** Control account code this section reconciles to (from the company settings, not hardcoded). */
    controlAccountCode: string;
    /** Where that account came from: the GL mapping, the company settings, or the legacy default. */
    controlAccountSource: 'gl_mapping' | 'settings' | 'default';
    /** Arabic warning when the company has no account configured and the report fell back to a default. */
    controlAccountWarning: string | null;
    controlDebit: string;
    controlCredit: string;
    /** Ledger net of the control account (credit minus debit) as of the report date. */
    controlNet: string;
    /** Residual of the equation: controlNet - partyNet - componentsTotal. Never a number chosen to close it. */
    unexplained: string;
    /** True only when the residual is zero. Same flag as equation.holds: the report fails loudly otherwise. */
    reconciles: boolean;
    /** Explicit equation: controlNet = partyNet + componentsTotal + unexplained. */
    equation: OpsControlReconciliation;
    /** Every movement on the control account, grouped by the document type that posted it. */
    ledgerTypes: OpsControlLedgerType[];
    /** Ledger net carried by the types that belong to a customer or supplier document. */
    partyLedgerNet: string;
    /** Types with no party document behind them: the reconciling components. */
    components: OpsControlLedgerType[];
    /** How many supplier documents are reversed, and how much open amount that removed. */
    reversedInvoiceCount: number;
    reversedOpenAmount: string;
    suppliers: OpsApSupplierSummary[];
    /** Goods received and not yet invoiced: the credit balance of the goods-receipt clearing account (GRNI). Not part of totalOpen. */
    receivedNotInvoiced: string;
    receivedNotInvoicedAccountCode: string | null;
  };
  netReceivablesMinusPayables: string;
}

export class OperationalReportsService {
  constructor(
    private cashRegisterRepo: CashRegisterRepository = defaultCashRegisterRepository,
    private bankAccountRepo: BankAccountRepository = defaultBankAccountRepository,
    private arAgingService: ArAgingService = defaultArAgingService,
    private apOpenItemsService: ApOpenItemsService = defaultApOpenItemsService
  ) {}

  async getCashAndBankSummary(
    companyId: string,
    customExecutor?: DbExecutor
  ): Promise<OpsCashBankSummary> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }

    const run = async (tx: DbExecutor) => {
      const [rawRegisters, rawBanks, custodyRes] = await Promise.all([
        this.cashRegisterRepo.listByCompany(companyId, tx),
        this.bankAccountRepo.listByCompany(companyId, tx),
        tx.query<{ cnt: string | number; total: string | number }>(
          `SELECT COUNT(*)::int as cnt, COALESCE(SUM(amount), 0)::text as total
           FROM custody_records
           WHERE company_id = $1 AND status = 'open'`,
          [companyId]
        ),
      ]);

      const registers: CashSummaryRegisterItem[] = [];
      let totalCashUnits = BigInt(0);

      for (const reg of rawRegisters) {
        const sums = await this.cashRegisterRepo.sumMovements(companyId, reg.id, tx);
        const openUnits = toMinorUnits(reg.openingBalance, 2);
        const inUnits = toMinorUnits(sums.totalIn, 2);
        const outUnits = toMinorUnits(sums.totalOut, 2);
        const currentUnits = openUnits + inUnits - outUnits;
        totalCashUnits += currentUnits;
        registers.push({
          id: reg.id,
          code: reg.code,
          nameAr: reg.nameAr,
          isActive: reg.isActive,
          openingBalance: fromMinorUnits(openUnits, 2),
          totalIn: fromMinorUnits(inUnits, 2),
          totalOut: fromMinorUnits(outUnits, 2),
          currentBalance: fromMinorUnits(currentUnits, 2),
        });
      }

      const banks: CashSummaryBankItem[] = [];
      let totalBankUnits = BigInt(0);
      for (const b of rawBanks) {
        const bookUnits = toMinorUnits(b.bookBalance ?? b.openingBalance, 2);
        totalBankUnits += bookUnits;
        banks.push({
          id: b.id,
          code: b.code,
          nameAr: b.nameAr,
          bankName: b.bankName,
          currencyCode: b.currencyCode,
          isActive: b.isActive,
          openingBalance: fromMinorUnits(toMinorUnits(b.openingBalance, 2), 2),
          bookBalance: fromMinorUnits(bookUnits, 2),
          unmatchedStatementCount: b.unmatchedStatementCount ?? 0,
          lastReconciledAt: b.lastReconciledAt ?? null,
        });
      }

      const openCustodiesCount = Number(custodyRes.rows[0]?.cnt ?? 0);
      const openCustodyUnits = toMinorUnits(custodyRes.rows[0]?.total ?? '0', 2);

      return {
        registers,
        banks,
        openCustodiesCount,
        totalOpenCustodyAmount: fromMinorUnits(openCustodyUnits, 2),
        totalCashBalance: fromMinorUnits(totalCashUnits, 2),
        totalBankBalance: fromMinorUnits(totalBankUnits, 2),
        totalLiquidityPosition: fromMinorUnits(totalCashUnits + totalBankUnits, 2),
      };
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async getArApAgingSummary(
    companyId: string,
    customExecutor?: DbExecutor
  ): Promise<OpsArApAgingSummary> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }

    const run = async (tx: DbExecutor) => {
      const [arReport, apItems] = await Promise.all([
        this.arAgingService.getAgingReport(companyId, tx),
        this.apOpenItemsService.listOpenItems(companyId, undefined, tx),
      ]);

      // GRNI: received, not yet invoiced. Read from the clearing account of the published goods-receipt mapping, else the settings.
      let clearingId = '';
      try {
        const resolved = await defaultGlMappingService.resolve(companyId, 'accounting.grn_mapping');
        clearingId = (resolved.accounts.purchases_clearing_account_id || '').trim();
      } catch {
        clearingId = '';
      }
      if (clearingId === '') {
        const st = await tx.query<{ id: string | null }>(
          `SELECT purchases_clearing_account_id::text AS id FROM company_settings WHERE company_id = $1`,
          [companyId]
        );
        clearingId = (st.rows[0]?.id || '').trim();
      }
      let grniUnits = BigInt(0);
      let grniCode: string | null = null;
      if (clearingId !== '') {
        const g = await tx.query<{ code: string | null; net: string }>(
          `SELECT a.code AS code, COALESCE(SUM(l.credit - l.debit), 0)::text AS net
             FROM accounts a
             LEFT JOIN journal_lines l ON l.account_id = a.id AND l.company_id = a.company_id
             LEFT JOIN journal_entries e ON e.id = l.entry_id AND e.status = 'posted'
            WHERE a.id = $1 AND a.company_id = $2 AND (l.id IS NULL OR e.id IS NOT NULL)
            GROUP BY a.code`,
          [clearingId, companyId]
        );
        if (g.rows[0]) {
          grniCode = g.rows[0].code;
          grniUnits = toMinorUnits(g.rows[0].net, 2);
          if (grniUnits < BigInt(0)) grniUnits = BigInt(0);
        }
      }

      const arTotalUnits = toMinorUnits(arReport.grandTotalOpen, 2);
      const ar030 = toMinorUnits(arReport.grandTotal0To30, 2);
      const ar3160 = toMinorUnits(arReport.grandTotal31To60, 2);
      const ar61Plus = toMinorUnits(arReport.grandTotal61Plus, 2);
      const arCreditUnits = toMinorUnits(arReport.grandTotalCredit ?? 0, 2);
      const arNetUnits = arTotalUnits - arCreditUnits;

      // Every open item with a non-zero signed balance: positive = we owe the supplier,
      // negative = the supplier owes us (credit we hold). Credits are reported, not dropped.
      const apRelevant = apItems.filter(
        (item) => toMinorUnits(item.signedBalance ?? item.remainingOpenAmount, 2) !== BigInt(0)
      );
      const apOpenOnly = apRelevant.filter(
        (item) => toMinorUnits(item.signedBalance ?? item.remainingOpenAmount, 2) > BigInt(0)
      );
      let apTotalUnits = BigInt(0);
      let apCreditUnits = BigInt(0);
      let ap030 = BigInt(0);
      let ap3160 = BigInt(0);
      let ap61Plus = BigInt(0);

      const supplierAcc = new Map<
        string,
        {
          supplierId: string;
          supplierCode: string;
          supplierNameAr: string;
          invoiceCount: number;
          total: bigint;
          credit: bigint;
          b030: bigint;
          b3160: bigint;
          b61: bigint;
        }
      >();

      for (const item of apRelevant) {
        const signedUnits = toMinorUnits(item.signedBalance ?? item.remainingOpenAmount, 2);
        const isCredit = signedUnits < BigInt(0);
        const remUnits = isCredit ? BigInt(0) : signedUnits;
        if (isCredit) apCreditUnits += -signedUnits;
        apTotalUnits += remUnits;

        let entry = supplierAcc.get(item.supplierId);
        if (!entry) {
          entry = {
            supplierId: item.supplierId,
            supplierCode: item.supplierCode,
            supplierNameAr: item.supplierNameAr,
            invoiceCount: 0,
            total: BigInt(0),
            credit: BigInt(0),
            b030: BigInt(0),
            b3160: BigInt(0),
            b61: BigInt(0),
          };
          supplierAcc.set(item.supplierId, entry);
        }

        entry.invoiceCount++;
        entry.total += remUnits;
        if (isCredit) entry.credit += -signedUnits;

        if (isCredit) {
          // A credit has no aging bucket: it is not overdue debt.
        } else if (item.agingDays > 60) {
          ap61Plus += remUnits;
          entry.b61 += remUnits;
        } else if (item.agingDays > 30) {
          ap3160 += remUnits;
          entry.b3160 += remUnits;
        } else {
          ap030 += remUnits;
          entry.b030 += remUnits;
        }
      }

      const suppliers: OpsApSupplierSummary[] = Array.from(supplierAcc.values()).map((s) => ({
        supplierId: s.supplierId,
        supplierCode: s.supplierCode,
        supplierNameAr: s.supplierNameAr,
        invoiceCount: s.invoiceCount,
        totalOpenAmount: fromMinorUnits(s.total, 2),
        creditBalance: fromMinorUnits(s.credit, 2),
        netBalance: fromMinorUnits(s.total - s.credit, 2),
        bucket0To30: fromMinorUnits(s.b030, 2),
        bucket31To60: fromMinorUnits(s.b3160, 2),
        bucket61Plus: fromMinorUnits(s.b61, 2),
      }));

      // Control accounts are read straight from the ledger, but the ledger is filtered by the
      // EFFECTIVE date of each entry (see ctl_lines below): an entry is included only when its own
      // entry date, the date of the document behind it, and the date of the entry it reverses are
      // all on or before today. A future-dated document therefore takes its reversal and its
      // allocations out of the control with it, so one half of a pair can never land alone.
      // The control figure is the sum of the type breakdown below - one query, one source of truth.
      const apNetUnits = apTotalUnits - apCreditUnits;

      // Operation type is resolved from the document that posted the entry, never from line_memo.
      // journal_entries carries no type column, so every document table that stores a journal_entry_id
      // is unioned into one (entry -> type, reference, has-party) map and left-joined to the lines.
      // A line whose entry has no document is a manual entry; a line whose entry reverses another
      // entry is a reversal. This is the only way to say WHAT moved the control account.
      //
      // The union is built from the tables that actually exist in this database: a deployment can lag
      // behind the migration set, and a missing optional table must not take the whole report down.
      // The control accounts come from the company's own configuration, never from a hardcoded code.
      // Order: the GL mapping of the posting path (AP is wired), then the company settings columns,
      // then the legacy 1200/2100 default - and a fallback is always declared in the response so the
      // screen can warn instead of quietly reporting against an account the company does not use.
      type ControlAccount = { accountId: string; code: string; source: 'gl_mapping' | 'settings' | 'default'; warning: string | null };
      const readSettingsAccounts = async (): Promise<{ ar: string; ap: string }> => {
        try {
          const r = await tx.query<{ ar: string | null; ap: string | null }>(
            `SELECT accounts_receivable_account_id::text AS ar, accounts_payable_account_id::text AS ap
               FROM company_settings WHERE company_id = $1`,
            [companyId]
          );
          return { ar: (r.rows[0]?.ar || '').trim(), ap: (r.rows[0]?.ap || '').trim() };
        } catch {
          return { ar: '', ap: '' };
        }
      };
      const settingsAccounts = await readSettingsAccounts();
      let arConfigured = settingsAccounts.ar;
      let apConfigured = settingsAccounts.ap;
      let arSource: ControlAccount['source'] = arConfigured ? 'settings' : 'default';
      let apSource: ControlAccount['source'] = apConfigured ? 'settings' : 'default';
      if (!apConfigured) {
        try {
          const mapped = await defaultGlMappingService.resolve(companyId, 'accounting.purchase_invoice_mapping');
          const v = (mapped.accounts.accounts_payable_account_id || '').trim();
          if (v !== '') {
            apConfigured = v;
            apSource = 'gl_mapping';
          }
        } catch {
          /* the mapping event may not be wired in this deployment: the settings and the default still apply */
        }
      }
      const codeRows = await tx.query<{ id: string; code: string }>(
        `SELECT id::text AS id, code FROM accounts WHERE company_id = $1 AND code = ANY($2::text[])`,
        [companyId, ['1200', '2100']]
      );
      const idOfCode = (code: string) => codeRows.rows.find((r) => r.code === code)?.id || '';
      const arAccountId = arConfigured !== '' ? arConfigured : idOfCode('1200');
      const apAccountId = apConfigured !== '' ? apConfigured : idOfCode('2100');
      const configuredRows = await tx.query<{ id: string; code: string }>(
        `SELECT id::text AS id, code FROM accounts WHERE company_id = $1 AND id = ANY($2::uuid[])`,
        [companyId, [arAccountId, apAccountId].filter((x) => x !== '')]
      );
      const codeOfId = (id: string, fallback: string) => configuredRows.rows.find((r) => r.id === id)?.code || fallback;
      const controlAccount = (kind: 'ar' | 'ap'): ControlAccount => {
        const accountId = kind === 'ar' ? arAccountId : apAccountId;
        const fallbackCode = kind === 'ar' ? '1200' : '2100';
        const configured = kind === 'ar' ? arConfigured : apConfigured;
        const source = kind === 'ar' ? arSource : apSource;
        const code = codeOfId(accountId, fallbackCode);
        const warning =
          configured !== ''
            ? null
            : `Ø­Ø³Ø§Ø¨ ${kind === 'ar' ? 'Ø§ÙØ°ÙÙ Ø§ÙÙØ¯ÙÙØ© (Ø§ÙØ¹ÙÙØ§Ø¡)' : 'Ø§ÙØ°ÙÙ Ø§ÙØ¯Ø§Ø¦ÙØ© (Ø§ÙÙÙØ±Ø¯ÙÙ)'} ØºÙØ± ÙØ¶Ø¨ÙØ· ÙÙ Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª Ø§ÙØ´Ø±ÙØ© â `
              + `Ø§ÙØªÙØ±ÙØ± Ø§Ø³ØªØ®Ø¯Ù Ø§ÙØ­Ø³Ø§Ø¨ Ø§ÙØ§ÙØªØ±Ø§Ø¶Ù ${fallbackCode}${accountId === '' ? ' ÙÙÙ ØºÙØ± ÙÙØ¬ÙØ¯ ÙÙ Ø¯ÙÙÙ Ø§ÙØ­Ø³Ø§Ø¨Ø§Øª' : ''}. `
              + 'Ø§Ø¶Ø¨Ø· Ø§ÙØ­Ø³Ø§Ø¨ ÙÙ Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª Ø§ÙØ´Ø±ÙØ© Ø­ØªÙ ÙØ§ ØªÙÙØ§Ø±Ù Ø§ÙØ£Ø±ØµØ¯Ø© Ø¨Ø­Ø³Ø§Ø¨ ØºÙØ± ÙØ³ØªØ®Ø¯Ù.';
        return { accountId, code, source, warning };
      };
      const arControlAccount = controlAccount('ar');
      const apControlAccount = controlAccount('ap');

      const docSources: Array<{
        table: string;
        type: string;
        ref: string;
        party: string;
        /** The document's own date, or NULL when the table carries none (the entry date is used). */
        dateSql: string;
        /** The invoice (or supplier invoice) this movement settles, so a future chain can be matched to the party layer. */
        invoiceSql: string;
        /** An allocation inherits the later of its own date and the date of the invoice it settles. */
        joinSql?: string;
      }> = [
        { table: 'sales_invoices', type: 'ÙÙØ§ØªÙØ± ÙØ¨ÙØ¹Ø§Øª', ref: 'invoice_no', party: 'TRUE', dateSql: 't.invoice_date', invoiceSql: 't.id' },
        {
          table: 'sales_collections',
          type: 'ØªØ­ØµÙÙØ§Øª ÙÙ Ø§ÙØ¹ÙÙØ§Ø¡',
          ref: 'collection_no',
          party: 'TRUE',
          dateSql: 'GREATEST(t.collection_date, inv.invoice_date)',
          invoiceSql: 't.invoice_id',
          joinSql: 'LEFT JOIN sales_invoices inv ON inv.id = t.invoice_id AND inv.company_id = t.company_id',
        },
        {
          table: 'sales_returns',
          type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ¨ÙØ¹Ø§Øª',
          ref: 'return_no',
          party: 'TRUE',
          dateSql: 'GREATEST(t.return_date, inv.invoice_date)',
          invoiceSql: 't.invoice_id',
          joinSql: 'LEFT JOIN sales_invoices inv ON inv.id = t.invoice_id AND inv.company_id = t.company_id',
        },
        { table: 'cash_receipt_vouchers', type: 'Ø³ÙØ¯Ø§Øª ÙØ¨Ø¶', ref: 'voucher_no', party: 'FALSE', dateSql: 't.voucher_date', invoiceSql: 'NULL::uuid' },
        { table: 'cash_payment_vouchers', type: 'Ø³ÙØ¯Ø§Øª ØµØ±Ù', ref: 'voucher_no', party: 'FALSE', dateSql: 't.voucher_date', invoiceSql: 'NULL::uuid' },
        {
          table: 'adjustment_notes',
          type: 'Ø¥Ø´Ø¹Ø§Ø±Ø§Øª ØªØ³ÙÙØ©',
          ref: 'note_no',
          party: '(customer_id IS NOT NULL OR supplier_id IS NOT NULL)',
          dateSql: 'NULL::date',
          invoiceSql: 'NULL::uuid',
        },
        { table: 'purch_supplier_invoices', type: 'ÙÙØ§ØªÙØ± ÙÙØ±Ø¯ÙÙ', ref: 'invoice_no', party: 'TRUE', dateSql: 't.invoice_date', invoiceSql: 't.id' },
        {
          table: 'purch_supplier_payments',
          type: 'ÙØ¯ÙÙØ¹Ø§Øª ÙÙØ±Ø¯ÙÙ',
          ref: 'payment_no',
          party: 'TRUE',
          dateSql: 'GREATEST(t.payment_date, inv.invoice_date)',
          invoiceSql: 't.invoice_id',
          joinSql: 'LEFT JOIN purch_supplier_invoices inv ON inv.id = t.invoice_id AND inv.company_id = t.company_id',
        },
        {
          table: 'purch_returns',
          type: 'ÙØ±ØªØ¬Ø¹Ø§Øª ÙØ´ØªØ±ÙØ§Øª',
          ref: 'return_no',
          party: 'TRUE',
          dateSql: 'GREATEST(t.return_date, inv.invoice_date)',
          invoiceSql: 't.invoice_id',
          joinSql: 'LEFT JOIN purch_supplier_invoices inv ON inv.id = t.invoice_id AND inv.company_id = t.company_id',
        },
        { table: 'purch_supplier_credit_notes', type: 'Ø¥Ø´Ø¹Ø§Ø±Ø§Øª Ø¯Ø§Ø¦Ù ÙÙØ±Ø¯ÙÙ', ref: 'note_no', party: 'TRUE', dateSql: 'NULL::date', invoiceSql: 'NULL::uuid' },
        { table: 'purch_supplier_credit_refunds', type: 'Ø§Ø³ØªØ±Ø¯Ø§Ø¯Ø§Øª Ø£Ø±ØµØ¯Ø© ÙÙØ±Ø¯ÙÙ', ref: 'refund_no', party: 'TRUE', dateSql: 'NULL::date', invoiceSql: 'NULL::uuid' },
      ];
      const existing = await tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
        [docSources.map((d) => d.table)]
      );
      const present = new Set(existing.rows.map((r) => r.table_name));
      const unionSql = docSources
        .filter((d) => present.has(d.table))
        .map(
          (d) =>
            `SELECT t.journal_entry_id AS je_id, '${d.type}'::text AS type, t.${d.ref}::text AS ref, ${d.party} AS has_party,
                    (${d.dateSql})::date AS doc_date, (${d.invoiceSql})::uuid AS invoice_id
               FROM ${d.table} t
               ${d.joinSql ?? ''}
              WHERE t.company_id = $1 AND t.journal_entry_id IS NOT NULL`
        )
        .join('\n           UNION ALL\n           ');

      // The control figure IS the ledger: every posted line on the control account, with no date filter,
      // so it always equals the same account's net in the trial balance at the same instant. The effective
      // date only CLASSIFIES a line now; it never removes one from the control. A future-dated chain that
      // the party layer cannot show becomes a named component instead of quietly moving the control.
      const docCte = `doc AS (
           ${unionSql || 'SELECT NULL::uuid AS je_id, NULL::text AS type, NULL::text AS ref, FALSE AS has_party, NULL::date AS doc_date, NULL::uuid AS invoice_id WHERE FALSE'}
         ), doc_one AS (
           SELECT DISTINCT ON (je_id) je_id, type, ref, has_party, doc_date, invoice_id FROM doc ORDER BY je_id
         ), ctl_all AS (
           SELECT a.code AS code,
                  l.entry_id AS entry_id,
                  l.debit AS debit,
                  l.credit AS credit,
                  d.type AS doc_type,
                  d.ref AS ref,
                  d.invoice_id AS invoice_id,
                  COALESCE(d.has_party, FALSE) AS has_party,
                  a.id::text AS account_id,
                  EXISTS (SELECT 1 FROM journal_entries o WHERE o.reversed_by_entry_id = e.id) AS is_reversal,
                  (GREATEST(e.entry_date, COALESCE(d.doc_date, e.entry_date), COALESCE(orig.entry_date, e.entry_date)) > CURRENT_DATE) AS is_future
             FROM journal_lines l
             JOIN journal_entries e ON e.id = l.entry_id AND e.status = 'posted'
             JOIN accounts a ON a.id = l.account_id AND a.company_id = l.company_id
             LEFT JOIN doc_one d ON d.je_id = l.entry_id
             LEFT JOIN journal_entries orig ON orig.reversed_by_entry_id = e.id AND orig.company_id = e.company_id
            WHERE a.company_id = $1 AND a.id = ANY($2::uuid[])
         )`;

      const typeRes = await tx.query<{
        account_id: string;
        code: string;
        type: string | null;
        entry_count: number;
        net: string;
        refs: string[] | null;
        has_party: boolean;
        code_debit: string;
        code_credit: string;
      }>(
        `WITH ${docCte}, totals AS (
           SELECT account_id, SUM(debit) AS t_debit, SUM(credit) AS t_credit
             FROM ctl_all
            GROUP BY account_id
         ), agg AS (
           SELECT account_id,
                  code,
                  COALESCE(doc_type, CASE WHEN is_reversal THEN 'Ø¹ÙÙØ³' ELSE 'ÙÙÙØ¯ ÙØ¯ÙÙØ© (Ø¨Ø¯ÙÙ ÙØ³ØªÙØ¯)' END) AS type,
                  COUNT(DISTINCT entry_id)::int AS entry_count,
                  COALESCE(SUM(debit - credit), 0)::text AS net,
                  (ARRAY_AGG(DISTINCT ref) FILTER (WHERE ref IS NOT NULL))[1:3] AS refs,
                  COALESCE(BOOL_OR(has_party), FALSE) AS has_party
             FROM ctl_all
            WHERE is_future = FALSE
            GROUP BY account_id, code, doc_type, is_reversal
         )
         SELECT t.account_id,
                COALESCE(a.code, '') AS code,
                a.type,
                COALESCE(a.entry_count, 0)::int AS entry_count,
                COALESCE(a.net, '0') AS net,
                a.refs,
                COALESCE(a.has_party, FALSE) AS has_party,
                t.t_debit::text AS code_debit,
                t.t_credit::text AS code_credit
           FROM totals t
           LEFT JOIN agg a ON a.account_id = t.account_id
          ORDER BY t.account_id, a.type`,
        [companyId, [arAccountId, apAccountId].filter((x) => x !== '')]
      );

      // Future-dated lines per document. They stay in the control and are named on the screen, so a
      // document dated after today can never pull the control away from the ledger again.
      const futureRes = await tx.query<{
        account_id: string;
        type: string;
        ref: string | null;
        invoice_id: string | null;
        entry_count: number;
        net: string;
      }>(
        `WITH ${docCte}
         SELECT account_id,
                COALESCE(doc_type, CASE WHEN is_reversal THEN 'Ø¹ÙÙØ³' ELSE 'ÙÙÙØ¯ ÙØ¯ÙÙØ© (Ø¨Ø¯ÙÙ ÙØ³ØªÙØ¯)' END) AS type,
                ref,
                invoice_id,
                COUNT(DISTINCT entry_id)::int AS entry_count,
                COALESCE(SUM(debit - credit), 0)::text AS net
           FROM ctl_all
          WHERE is_future = TRUE
          GROUP BY account_id, doc_type, is_reversal, ref, invoice_id`,
        [companyId, [arAccountId, apAccountId].filter((x) => x !== '')]
      );

      // The same filtered lines feed both the type breakdown and the account totals, so the control
      // figure can never disagree with the sum of the types it is built from.
      const codeTotals = new Map<string, { debit: bigint; credit: bigint }>();
      for (const r of typeRes.rows) {
        if (codeTotals.has(r.account_id)) continue;
        codeTotals.set(r.account_id, {
          debit: toMinorUnits(r.code_debit ?? '0', 2),
          credit: toMinorUnits(r.code_credit ?? '0', 2),
        });
      }
      const zeroCtl = { debit: BigInt(0), credit: BigInt(0) };
      const arCtl = codeTotals.get(arControlAccount.accountId) ?? zeroCtl;
      const apCtl = codeTotals.get(apControlAccount.accountId) ?? zeroCtl;

      const typesOf = (accountId: string, sign: number): OpsControlLedgerType[] =>
        typeRes.rows
          .filter((r) => r.account_id === accountId && r.type !== null)
          .map((r) => ({
            label: r.type ?? '',
            entryCount: Number(r.entry_count),
            amount: fromMinorUnits(toMinorUnits(r.net, 2) * BigInt(sign), 2),
            references: (r.refs ?? []).slice(0, 3),
            hasParty: r.has_party === true,
          }));
      const sumTypes = (rows: OpsControlLedgerType[]) =>
        rows.reduce((acc, r) => acc + toMinorUnits(r.amount, 2), BigInt(0));

      // The equation is the report's contract with the reader:
      //   controlNet = partyNet + componentsTotal + unexplained
      // The party layer is the invoice/supplier layer. Components are the ledger types with no party
      // document behind them, each named. `unexplained` is whatever is still missing after that; it is
      // never written into a component and never rounded away, so a non-zero value shows up as FAIL.
      // A future-dated line is named only when the party layer cannot show it: a future invoice that still
      // carries an open balance IS a party row, so its lines stay there and are never counted twice.
      // Every line therefore lands in exactly one place: a party row, a named component, or unexplained.
      const partyInvoiceIds = (accountId: string): Set<string> => {
        const ids = new Set<string>();
        if (accountId === arControlAccount.accountId) for (const i of arReport.items) ids.add(i.invoiceId);
        if (accountId === apControlAccount.accountId) for (const i of apOpenOnly) ids.add(i.invoiceId);
        return ids;
      };
      const futureTotals = (accountId: string, sign: number) => {
        const ids = partyInvoiceIds(accountId);
        let all = BigInt(0);
        let named = BigInt(0);
        let count = 0;
        const refs: string[] = [];
        for (const r of futureRes.rows) {
          if (r.account_id !== accountId) continue;
          const units = toMinorUnits(r.net, 2) * BigInt(sign);
          all += units;
          if (r.invoice_id !== null && ids.has(r.invoice_id)) continue;
          named += units;
          count += Number(r.entry_count) || 0;
          if (r.ref) refs.push(r.ref);
        }
        return { all, named, count, refs: refs.slice(0, 3) };
      };

      const buildControl = (
        accountId: string,
        sign: number,
        partyUnits: bigint,
        future: { all: bigint; named: bigint; count: number; refs: string[] }
      ) => {
        const ledgerTypes = typesOf(accountId, sign);
        const partyLedgerUnits = sumTypes(ledgerTypes.filter((t) => t.hasParty));
        const components = ledgerTypes.filter((t) => !t.hasParty);
        if (future.count > 0 || future.named !== BigInt(0)) {
          components.push({
            label: 'ÙØ³ØªÙØ¯Ø§Øª Ø¨ØªØ§Ø±ÙØ® ÙØ³ØªÙØ¨ÙÙ (Ø®Ø§Ø±Ø¬ Ø§ÙØ£Ø¹ÙØ§Ø±)',
            entryCount: future.count,
            amount: fromMinorUnits(future.named, 2),
            references: future.refs,
            hasParty: false,
          });
        }
        const componentsUnits = sumTypes(components);
        const controlUnits = sumTypes(ledgerTypes) + future.all;
        // `unexplained` is the residual of the equation, never a number chosen to close it:
        //   unexplained = controlNet - partyNet - componentsTotal
        // The equation is therefore an identity; `holds` and `reconciles` are the SAME flag and
        // answer the only question that matters: is the residual zero? A non-zero value is a FAIL
        // that names a real gap between the ledger and the party layer, and no code may absorb it.
        const unexplainedUnits = controlUnits - partyUnits - componentsUnits;
        const closed = unexplainedUnits === BigInt(0);
        return {
          ledgerTypes,
          partyLedgerNet: fromMinorUnits(partyLedgerUnits, 2),
          components,
          unexplained: fromMinorUnits(unexplainedUnits, 2),
          reconciles: closed,
          equation: {
            controlNet: fromMinorUnits(controlUnits, 2),
            partyNet: fromMinorUnits(partyUnits, 2),
            componentsTotal: fromMinorUnits(componentsUnits, 2),
            unexplained: fromMinorUnits(unexplainedUnits, 2),
            holds: closed,
          },
        };
      };
      // A reversed invoice is no longer owed: its reversal cancels the posting that created it.
      // Both sides are removed together - the invoice leaves the open items and the reversal leaves
      // the components - so a reversed document cannot show up as an unexplained gap. A reversal with
      // no invoice behind it stays as its own named component instead of vanishing.
      // No control account resolved means there is nothing to reconcile the reversals against: skip the
      // query instead of passing an empty string where Postgres expects a uuid (22P02).
      const reversalRows = async (docTable: string, invoiceNoCol: string, accountId: string) =>
        accountId === ''
          ? []
          : (
          await tx.query<{ reversal_entry_id: string; net: string; invoice_id: string | null; invoice_no: string | null }>(
            `SELECT r.id::text AS reversal_entry_id,
                    COALESCE(rl.net, 0)::text AS net,
                    si.id::text AS invoice_id,
                    si.${invoiceNoCol}::text AS invoice_no
               FROM journal_entries r
               LEFT JOIN journal_entries o ON o.reversed_by_entry_id = r.id AND o.company_id = r.company_id
               LEFT JOIN ${docTable} si ON si.journal_entry_id = o.id AND si.company_id = o.company_id
               LEFT JOIN LATERAL (
                 SELECT SUM(l.debit - l.credit) AS net
                   FROM journal_lines l
                   JOIN accounts a ON a.id = l.account_id AND a.company_id = l.company_id
                  WHERE l.entry_id = r.id AND l.company_id = $1 AND a.id = $2
               ) rl ON TRUE
              WHERE r.company_id = $1 AND r.status = 'posted' AND rl.net IS NOT NULL AND o.id IS NOT NULL
                AND r.entry_date <= CURRENT_DATE AND o.entry_date <= CURRENT_DATE`,
            [companyId, accountId]
          )
        ).rows;

      const applyReversals = (
        control: ReturnType<typeof buildControl>,
        reversals: Array<{ reversal_entry_id: string; net: string; invoice_id: string | null; invoice_no: string | null }>,
        openItems: Array<{ invoiceId: string; remainingOpenAmount: number }>,
        partyUnits: bigint,
        sign: number
      ) => {
        const matched = reversals.filter((r) => r.invoice_id !== null);
        const unmatched = reversals.filter((r) => r.invoice_id === null);
        const reversedInvoiceIds = new Set(matched.map((r) => r.invoice_id as string));
        const reversedOpenUnits = openItems
          .filter((i) => reversedInvoiceIds.has(i.invoiceId))
          .reduce((acc, i) => acc + BigInt(Math.round(Number(i.remainingOpenAmount || 0) * 100)), BigInt(0));
        const matchedUnits = matched.reduce((acc, r) => acc + toMinorUnits(r.net, 2) * BigInt(sign), BigInt(0));
        const unmatchedUnits = unmatched.reduce((acc, r) => acc + toMinorUnits(r.net, 2) * BigInt(sign), BigInt(0));

        const partyLedgerUnits = toMinorUnits(control.partyLedgerNet, 2) + matchedUnits;
        const partyOpenUnits = partyUnits - reversedOpenUnits;

        // The aggregate reversal type is replaced by its unmatched part: the matched ones are already
        // netted against the invoices they cancelled.
        const components = reversals.length > 0 ? control.components.filter((c) => c.label !== 'Ø¹ÙÙØ³') : [...control.components];
        if (unmatched.length > 0) {
          components.push({
            label: 'Ø¹ÙÙØ³ Ø¨Ø¯ÙÙ ÙØ§ØªÙØ±Ø© ÙÙØ§Ø¨ÙØ©',
            entryCount: unmatched.length,
            amount: fromMinorUnits(unmatchedUnits, 2),
            references: unmatched.map((r) => r.invoice_no).filter((x): x is string => !!x).slice(0, 3),
            hasParty: false,
          });
        }
        const componentsUnits = components.reduce((acc, c) => acc + toMinorUnits(c.amount, 2), BigInt(0));
        // Same residual definition as buildControl, computed after the reversal layer moved the
        // reversed invoices out of the party net and their reversals out of the components.
        const unexplainedUnits =
          toMinorUnits(control.equation.controlNet, 2) - partyOpenUnits - componentsUnits;
        const closed = unexplainedUnits === BigInt(0);

        return {
          components,
          reversedInvoiceIds,
          reversedInvoiceCount: reversedInvoiceIds.size,
          reversedOpenAmount: fromMinorUnits(reversedOpenUnits, 2),
          partyLedgerNet: fromMinorUnits(partyLedgerUnits, 2),
          partyNet: fromMinorUnits(partyOpenUnits, 2),
          unexplained: fromMinorUnits(unexplainedUnits, 2),
          reconciles: closed,
          equation: {
            controlNet: control.equation.controlNet,
            partyNet: fromMinorUnits(partyOpenUnits, 2),
            componentsTotal: fromMinorUnits(componentsUnits, 2),
            unexplained: fromMinorUnits(unexplainedUnits, 2),
            holds: closed,
          },
        };
      };

      const arFuture = futureTotals(arControlAccount.accountId, 1);
      const apFuture = futureTotals(apControlAccount.accountId, -1);
      const arControl = buildControl(arControlAccount.accountId, 1, arNetUnits, arFuture);
      const apControl = buildControl(apControlAccount.accountId, -1, apNetUnits, apFuture);
      const arReversals = await reversalRows('sales_invoices', 'invoice_no', arControlAccount.accountId);
      const apReversals = await reversalRows('purch_supplier_invoices', 'invoice_no', apControlAccount.accountId);
      const arAdjusted = applyReversals(arControl, arReversals, arReport.items, arNetUnits, 1);
      const apAdjusted = applyReversals(apControl, apReversals, apOpenOnly, apNetUnits, -1);
      const round2 = (n: number) => Math.round(n * 100) / 100;
      const arReversedInvoiceIds = arAdjusted.reversedInvoiceIds;
      const arReversedByCustomer = new Map<string, { open: number; b030: number; b3160: number; b61: number }>();
      for (const item of arReport.items) {
        if (!arReversedInvoiceIds.has(item.invoiceId)) continue;
        const open = Number(item.remainingOpenAmount) || 0;
        const acc = arReversedByCustomer.get(item.customerId) ?? { open: 0, b030: 0, b3160: 0, b61: 0 };
        acc.open += open;
        if (item.bucket === '0-30') acc.b030 += open;
        else if (item.bucket === '31-60') acc.b3160 += open;
        else acc.b61 += open;
        arReversedByCustomer.set(item.customerId, acc);
      }
      const arCustomersAdjusted = arReport.customerSummaries.map((c) => {
        const cut = arReversedByCustomer.get(c.customerId);
        if (!cut) return c;
        return {
          ...c,
          invoiceCount: Math.max(0, c.invoiceCount - 0),
          totalOpenAmount: round2(Number(c.totalOpenAmount) - cut.open),
          netBalance: round2(Number(c.netBalance ?? c.totalOpenAmount) - cut.open),
          bucket0To30: round2(Number(c.bucket0To30) - cut.b030),
          bucket31To60: round2(Number(c.bucket31To60) - cut.b3160),
          bucket61Plus: round2(Number(c.bucket61Plus) - cut.b61),
        };
      });
      const arTotalOpenAdjusted = arCustomersAdjusted.reduce((acc, c) => acc + Math.round(Number(c.totalOpenAmount) * 100), 0);
      const arControlFinal = { ...arControl, ...arAdjusted, reversedInvoiceIds: undefined };
      const apControlFinal = { ...apControl, ...apAdjusted, reversedInvoiceIds: undefined };

      return {
        ar: {
          openInvoiceCount: arReport.items.length,
          customerCount: arReport.customerSummaries.length,
          totalOpen: fromMinorUnits(BigInt(arTotalOpenAdjusted), 2),
          totalCredit: fromMinorUnits(arCreditUnits, 2),
          totalNet: fromMinorUnits(BigInt(arTotalOpenAdjusted) - arCreditUnits, 2),
          bucket0To30: fromMinorUnits(ar030, 2),
          bucket31To60: fromMinorUnits(ar3160, 2),
          bucket61Plus: fromMinorUnits(ar61Plus, 2),
          controlAccountCode: arControlAccount.code,
          controlAccountSource: arControlAccount.source,
          controlAccountWarning: arControlAccount.warning,
          controlDebit: fromMinorUnits(arCtl.debit, 2),
          controlCredit: fromMinorUnits(arCtl.credit, 2),
          controlNet: arAdjusted.equation.controlNet,
          ...arControlFinal,
          customers: arCustomersAdjusted.map((c) => ({
            customerId: c.customerId,
            customerCode: c.customerCode,
            customerNameAr: c.customerNameAr,
            invoiceCount: c.invoiceCount,
            totalOpenAmount: fromMinorUnits(toMinorUnits(c.totalOpenAmount, 2), 2),
            creditBalance: fromMinorUnits(toMinorUnits(c.creditBalance ?? 0, 2), 2),
            netBalance: fromMinorUnits(toMinorUnits(c.netBalance ?? c.totalOpenAmount, 2), 2),
            bucket0To30: fromMinorUnits(toMinorUnits(c.bucket0To30, 2), 2),
            bucket31To60: fromMinorUnits(toMinorUnits(c.bucket31To60, 2), 2),
            bucket61Plus: fromMinorUnits(toMinorUnits(c.bucket61Plus, 2), 2),
          })),
        },
        ap: {
          openInvoiceCount: apOpenOnly.length,
          supplierCount: suppliers.length,
          totalOpen: fromMinorUnits(apTotalUnits, 2),
          totalCredit: fromMinorUnits(apCreditUnits, 2),
          totalNet: fromMinorUnits(apTotalUnits - apCreditUnits, 2),
          bucket0To30: fromMinorUnits(ap030, 2),
          bucket31To60: fromMinorUnits(ap3160, 2),
          bucket61Plus: fromMinorUnits(ap61Plus, 2),
          controlAccountCode: apControlAccount.code,
          controlAccountSource: apControlAccount.source,
          controlAccountWarning: apControlAccount.warning,
          controlDebit: fromMinorUnits(apCtl.debit, 2),
          controlCredit: fromMinorUnits(apCtl.credit, 2),
          controlNet: apAdjusted.equation.controlNet,
          ...apControlFinal,
          suppliers,
          receivedNotInvoiced: fromMinorUnits(grniUnits, 2),
          receivedNotInvoicedAccountCode: grniCode,
        },
        netReceivablesMinusPayables: fromMinorUnits(arNetUnits - (apTotalUnits - apCreditUnits), 2),
      };
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }
}

export const defaultOperationalReportsService = new OperationalReportsService();
