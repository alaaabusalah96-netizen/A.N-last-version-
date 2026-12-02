import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { defaultOrgUnitService } from '../org/orgUnitService.js';
import { ForbiddenError, ValidationError } from '../http/errors.js';
import { toMinorUnits, fromMinorUnits } from '../lib/numeric.js';

export interface TrialBalanceRow {
  accountId: string;
  accountCode: string;
  accountNameAr: string;
  accountNameEn?: string | null;
  accountType: string;
  totalDebit: number;
  totalCredit: number;
  netBalance: number;
}

export interface TrialBalanceSummary {
  asOfDate?: string | null;
  orgUnitId?: string | null;
  orgUnitNameAr?: string | null;
  rows: TrialBalanceRow[];
  grandTotalDebit: number;
  grandTotalCredit: number;
  isBalanced: boolean;
}

/** Sentinel orgUnitId for journal entries that carry no organizational unit (legacy entries posted before units existed). */
export const UNASSIGNED_ORG_UNIT = 'unassigned';
export const UNASSIGNED_ORG_UNIT_NAME_AR = 'غير مخصص لوحدة';

export interface UnitReconciliationRow {
  orgUnitId: string | null;
  orgUnitNameAr: string;
  totalDebit: number;
  totalCredit: number;
  netBalance: number;
}

export interface UnitReconciliation {
  asOfDate?: string | null;
  company: { totalDebit: number; totalCredit: number };
  units: UnitReconciliationRow[];
  unassigned: UnitReconciliationRow;
  /** company total minus (all units + unassigned); must be 0 in both debit and credit. */
  differenceDebit: number;
  differenceCredit: number;
  reconciled: boolean;
}

export class TrialBalanceService {
  /**
   * Generates a Trial Balance summary for a company from POSTED journal lines only.
   * Asserts actor has read scope access for opts.orgUnitId if specified.
   * Uses withTenantTransaction to enforce tenant database isolation.
   */
  async getTrialBalance(
    companyId: string,
    opts?: { asOfDate?: string; orgUnitId?: string },
    actorId?: string,
    isPlatformAdmin: boolean = false
  ): Promise<TrialBalanceSummary> {
    const unassigned = opts?.orgUnitId === UNASSIGNED_ORG_UNIT;
    if (unassigned && actorId && !isPlatformAdmin) {
      const userScopes = await defaultOrgUnitService.listUserScopes(companyId, actorId);
      if (userScopes.length > 0) {
        throw new ForbiddenError('User is not authorized to view entries that are not assigned to an organizational unit');
      }
    } else if (unassigned) {
      // company-wide readers only; nothing more to assert
    } else if (actorId && !isPlatformAdmin) {
      const userScopes = await defaultOrgUnitService.listUserScopes(companyId, actorId);
      if (userScopes.length > 0) {
        if (!opts?.orgUnitId) {
          throw new ValidationError('Organizational unit filter (orgUnitId) is required for scoped users to generate Trial Balance');
        }
        const allowed = await defaultOrgUnitService.assertUserOrgAccess(
          companyId,
          actorId,
          opts.orgUnitId,
          'read',
          isPlatformAdmin
        );
        if (!allowed) {
          throw new ForbiddenError('User is not authorized to view trial balance for this organizational unit scope');
        }
      }
    } else if (actorId && opts?.orgUnitId) {
      const allowed = await defaultOrgUnitService.assertUserOrgAccess(
        companyId,
        actorId,
        opts.orgUnitId,
        'read',
        isPlatformAdmin
      );
      if (!allowed) {
        throw new ForbiddenError('User is not authorized to view trial balance for this organizational unit scope');
      }
    }

    return await withTenantTransaction(companyId, async (executor: DbExecutor) => {
      let orgUnitNameAr: string | null = null;

      if (unassigned) {
        orgUnitNameAr = UNASSIGNED_ORG_UNIT_NAME_AR;
      } else if (opts?.orgUnitId) {
        const orgRes = await executor.query<{ name_ar: string }>(
          `SELECT name_ar FROM org_units WHERE id = $1 AND company_id = $2`,
          [opts.orgUnitId, companyId]
        );
        if (orgRes.rows.length > 0) {
          orgUnitNameAr = orgRes.rows[0].name_ar;
        }
      }

      // Aggregate posted journal lines joined with accounts via subquery (posted entries only)
      const sql = `
        SELECT 
          a.id as "accountId",
          a.code as "accountCode",
          a.name_ar as "accountNameAr",
          a.name_en as "accountNameEn",
          a.account_type as "accountType",
          COALESCE(x.total_debit, 0)::text as "totalDebit",
          COALESCE(x.total_credit, 0)::text as "totalCredit",
          (COALESCE(x.total_debit, 0) - COALESCE(x.total_credit, 0))::text as "netBalance"
        FROM accounts a
        LEFT JOIN (
          SELECT 
            l.account_id,
            SUM(l.debit) as total_debit,
            SUM(l.credit) as total_credit
          FROM journal_lines l
          INNER JOIN journal_entries e 
            ON e.id = l.entry_id AND e.company_id = l.company_id
          WHERE e.status = 'posted'
            AND l.company_id = $1
            AND ($2::date IS NULL OR e.entry_date <= $2::date)
            AND ($3::uuid IS NULL OR e.org_unit_id = $3::uuid)
            AND (NOT $4::boolean OR e.org_unit_id IS NULL)
          GROUP BY l.account_id
        ) x ON x.account_id = a.id
        WHERE a.company_id = $1 AND a.is_postable = true
        ORDER BY a.code ASC
      `;

      const res = await executor.query<TrialBalanceRow>(sql, [
        companyId,
        opts?.asOfDate || null,
        unassigned ? null : opts?.orgUnitId || null,
        unassigned,
      ]);

      const mappedRows: TrialBalanceRow[] = res.rows.map((r: any) => ({
        ...r,
        totalDebit: Number(fromMinorUnits(toMinorUnits(r.totalDebit, 2), 2)),
        totalCredit: Number(fromMinorUnits(toMinorUnits(r.totalCredit, 2), 2)),
        netBalance: Number(fromMinorUnits(toMinorUnits(r.netBalance, 2), 2)),
      }));

      let debitUnits = BigInt(0);
      let creditUnits = BigInt(0);
      for (const row of res.rows) {
        debitUnits += toMinorUnits((row as any).totalDebit, 2);
        creditUnits += toMinorUnits((row as any).totalCredit, 2);
      }

      return {
        asOfDate: opts?.asOfDate || null,
        orgUnitId: opts?.orgUnitId || null,
        orgUnitNameAr,
        rows: mappedRows,
        grandTotalDebit: Number(fromMinorUnits(debitUnits, 2)),
        grandTotalCredit: Number(fromMinorUnits(creditUnits, 2)),
        isBalanced: debitUnits === creditUnits,
      };
    });
  }

  /**
   * Reconciles per-unit trial balance totals to the company total (read-only). Entries without an organizational
   * unit are reported as an explicit "unassigned" line, so units + unassigned always equal the company total.
   * Company-wide readers only: a user with unit scopes is refused.
   */
  async getUnitReconciliation(
    companyId: string,
    opts?: { asOfDate?: string },
    actorId?: string,
    isPlatformAdmin: boolean = false
  ): Promise<UnitReconciliation> {
    if (actorId && !isPlatformAdmin) {
      const userScopes = await defaultOrgUnitService.listUserScopes(companyId, actorId);
      if (userScopes.length > 0) {
        throw new ForbiddenError('Unit reconciliation is available to company-wide readers only');
      }
    }
    // The company total comes from the trial balance itself (its own query, account-based and with its own
    // filters), not from the per-unit lines below, so a real gap between the two surfaces as a difference.
    const companyTb = await this.getTrialBalance(companyId, { asOfDate: opts?.asOfDate }, actorId, isPlatformAdmin);
    return await withTenantTransaction(companyId, async (executor: DbExecutor) => {
      const res = await executor.query<any>(
        `SELECT e.org_unit_id AS "orgUnitId", u.name_ar AS "nameAr",
                COALESCE(SUM(l.debit), 0)::text AS "totalDebit", COALESCE(SUM(l.credit), 0)::text AS "totalCredit"
           FROM journal_lines l
           INNER JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id
           LEFT JOIN org_units u ON u.id = e.org_unit_id AND u.company_id = e.company_id
          WHERE e.status = 'posted' AND l.company_id = $1 AND ($2::date IS NULL OR e.entry_date <= $2::date)
          GROUP BY e.org_unit_id, u.name_ar
          ORDER BY u.name_ar NULLS LAST`,
        [companyId, opts?.asOfDate || null]
      );
      const cd = toMinorUnits(companyTb.grandTotalDebit.toFixed(2), 2);
      const cc = toMinorUnits(companyTb.grandTotalCredit.toFixed(2), 2);
      let ud = BigInt(0);
      let uc = BigInt(0);
      const units: UnitReconciliationRow[] = [];
      let unassigned: UnitReconciliationRow = { orgUnitId: null, orgUnitNameAr: UNASSIGNED_ORG_UNIT_NAME_AR, totalDebit: 0, totalCredit: 0, netBalance: 0 };
      for (const r of res.rows) {
        const d = toMinorUnits(r.totalDebit, 2);
        const c = toMinorUnits(r.totalCredit, 2);
        const row: UnitReconciliationRow = {
          orgUnitId: r.orgUnitId,
          orgUnitNameAr: r.orgUnitId ? r.nameAr || '' : UNASSIGNED_ORG_UNIT_NAME_AR,
          totalDebit: Number(fromMinorUnits(d, 2)),
          totalCredit: Number(fromMinorUnits(c, 2)),
          netBalance: Number(fromMinorUnits(d - c, 2)),
        };
        if (r.orgUnitId) {
          units.push(row);
          ud += d;
          uc += c;
        } else {
          unassigned = row;
          ud += d;
          uc += c;
        }
      }
      const diffD = cd - ud;
      const diffC = cc - uc;
      return {
        asOfDate: opts?.asOfDate || null,
        company: { totalDebit: Number(fromMinorUnits(cd, 2)), totalCredit: Number(fromMinorUnits(cc, 2)) },
        units,
        unassigned,
        differenceDebit: Number(fromMinorUnits(diffD, 2)),
        differenceCredit: Number(fromMinorUnits(diffC, 2)),
        reconciled: diffD === BigInt(0) && diffC === BigInt(0),
      };
    });
  }
}

export const defaultTrialBalanceService = new TrialBalanceService();
