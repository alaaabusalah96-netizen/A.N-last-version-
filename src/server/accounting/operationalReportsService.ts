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

export interface OpsArApAgingSummary {
  ar: {
    openInvoiceCount: number;
    customerCount: number;
    totalOpen: string;
    /** Customer credit balances (advance / over-collection), positive. */
    totalCredit: string;
    /** totalOpen minus totalCredit: reconciles with the AR control account. */
    totalNet: string;
    bucket0To30: string;
    bucket31To60: string;
    bucket61Plus: string;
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
    /** totalOpen minus totalCredit: reconciles with the AP control account. */
    totalNet: string;
    bucket0To30: string;
    bucket31To60: string;
    bucket61Plus: string;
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

      return {
        ar: {
          openInvoiceCount: arReport.items.length,
          customerCount: arReport.customerSummaries.length,
          totalOpen: fromMinorUnits(arTotalUnits, 2),
          totalCredit: fromMinorUnits(arCreditUnits, 2),
          totalNet: fromMinorUnits(arNetUnits, 2),
          bucket0To30: fromMinorUnits(ar030, 2),
          bucket31To60: fromMinorUnits(ar3160, 2),
          bucket61Plus: fromMinorUnits(ar61Plus, 2),
          customers: arReport.customerSummaries.map((c) => ({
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
