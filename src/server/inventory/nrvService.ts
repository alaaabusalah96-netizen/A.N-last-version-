import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { ValidationError, NotFoundError } from '../http/errors.js';
import { isUuid } from '../http/validators.js';
import { defaultAuditService } from '../audit/auditService.js';
import { defaultAccountRepository } from '../accounting/accountRepository.js';
import { nrvAccountProblem } from '../accounting/reservedRoleAccounts.js';
import { defaultJournalService } from '../accounting/journalService.js';

const c2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
function num(v: unknown, label: string, allowZero: boolean): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) throw new ValidationError(`${label} غير صالح`);
  return c2(n);
}
function validDate(v: unknown, label: string): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) throw new ValidationError(`${label} غير صالح`);
  return v;
}

/**
 * Inventory at the lower of cost and net realisable value (IAS 2 para 9, 28-33), per item and warehouse.
 * NRV = estimated selling price less estimated costs of completion and sale. The write-down is posted to a loss account against a contra allowance
 * account, so cost layers and the inventory GL stay equal. A reversal gives back at most the allowance still outstanding (para 33).
 */
/** The loss may be taken to cost of sales (IAS 2 para 34); other system roles (cash, receivables, suppliers...) are refused. */
export const NRV_LOSS_EXTRA_ROLES = ['تكلفة البضاعة المباعة'];

export class NrvService {
  private async checkAccount(companyId: string, id: unknown, types: string[], label: string, tx: DbExecutor, extraAllowedRoles: string[] = []): Promise<void> {
    if (typeof id !== 'string' || !isUuid(id)) throw new ValidationError(`${label} غير صالح`);
    const a = await defaultAccountRepository.findById(companyId, id, tx);
    if (!a || !a.isActive || !a.isPostable) throw new ValidationError(`${label} غير موجود أو غير نشط أو غير صالح للترحيل`);
    if (!types.includes(a.accountType)) throw new ValidationError(`${label}: نوع الحساب غير مناسب`);
    const problem = await nrvAccountProblem(companyId, a, label, tx, extraAllowedRoles);
    if (problem) throw new ValidationError(problem);
  }

  /** Per item and warehouse: cost on hand, allowance outstanding, and a suggestion from the latest posted sales price (to be confirmed by the user). */
  async review(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT vb.warehouse_id as "warehouseId", w.name_ar as "warehouseNameAr", vb.item_id as "itemId", i.code as "itemCode", i.name_ar as "itemNameAr",
              vb.quantity::float8 as quantity, vb.total_cost::float8 as "totalCost",
              COALESCE((SELECT sum(CASE n.kind WHEN 'writedown' THEN n.amount ELSE -n.amount END) FROM inventory_nrv_writedowns n
                         WHERE n.company_id = vb.company_id AND n.warehouse_id = vb.warehouse_id AND n.item_id = vb.item_id),0)::float8 as allowance,
              (SELECT l.unit_price::float8 FROM sales_invoice_lines l JOIN sales_invoices s ON s.id = l.invoice_id AND s.company_id = l.company_id
                WHERE l.company_id = vb.company_id AND l.item_id = vb.item_id AND s.status = 'posted' ORDER BY s.invoice_date DESC, s.created_at DESC LIMIT 1) as "suggestedUnitPrice"
         FROM inv_valuation_balances vb JOIN inv_items i ON i.id = vb.item_id JOIN inv_warehouses w ON w.id = vb.warehouse_id
        WHERE vb.company_id = $1 AND vb.quantity > 0 ORDER BY i.code, w.name_ar`, [companyId])).rows);
  }

  async list(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT n.id, n.kind, to_char(n.test_date,'YYYY-MM-DD') as "testDate", i.code as "itemCode", i.name_ar as "itemNameAr", w.name_ar as "warehouseNameAr",
              n.cost_before::float8 as "costBefore", n.nrv_total::float8 as "nrvTotal", n.amount::float8 as amount, n.basis, n.journal_entry_id as "journalEntryId"
         FROM inventory_nrv_writedowns n JOIN inv_items i ON i.id = n.item_id JOIN inv_warehouses w ON w.id = n.warehouse_id ORDER BY n.test_date DESC, n.created_at DESC`)).rows);
  }

  /** input: warehouseId, itemId, testDate, estSellingPrice (per unit), estSellingCosts (total), basis, lossAccountId, allowanceAccountId. */
  async assess(companyId: string, input: any, actorId: string, isPlatformAdmin = false) {
    if (!isUuid(String(input?.warehouseId)) || !isUuid(String(input?.itemId))) throw new ValidationError('اختر الصنف والمخزن');
    const date = validDate(input?.testDate, 'تاريخ التقييم');
    const price = num(input?.estSellingPrice, 'سعر البيع المقدّر', true);
    const costs = num(input?.estSellingCosts ?? 0, 'تكاليف البيع المقدّرة', true);
    const basis = String(input?.basis ?? '').trim();
    if (!basis) throw new ValidationError('أساس تقدير صافي القيمة البيعية مطلوب (مثلاً: آخر سعر بيع، أو قائمة الأسعار، مع المرجع)');
    return withTenantTransaction(companyId, async (tx) => {
      // No company-wide lock: the balance row for this (warehouse, item) is locked
      // with FOR UPDATE below, so concurrent NRV assessments serialize per item only.
      await this.checkAccount(companyId, input.lossAccountId, ['expense'], 'حساب خسارة تخفيض المخزون', tx, NRV_LOSS_EXTRA_ROLES);
      await this.checkAccount(companyId, input.allowanceAccountId, ['asset'], 'حساب مخصص تخفيض المخزون', tx);
      const b = (await tx.query<any>(`SELECT quantity::float8 as q, total_cost::float8 as cost FROM inv_valuation_balances WHERE company_id = $1 AND warehouse_id = $2 AND item_id = $3 FOR UPDATE`,
        [companyId, input.warehouseId, input.itemId])).rows[0];
      if (!b || b.q <= 0) throw new NotFoundError('لا يوجد رصيد لهذا الصنف في هذا المخزن');
      const allow = (await tx.query<{ a: number }>(
        `SELECT COALESCE(sum(CASE kind WHEN 'writedown' THEN amount ELSE -amount END),0)::float8 as a FROM inventory_nrv_writedowns WHERE company_id = $1 AND warehouse_id = $2 AND item_id = $3`,
        [companyId, input.warehouseId, input.itemId])).rows[0].a;
      const cost = c2(b.cost);
      const nrv = c2(Math.max(0, b.q * price - costs));
      const carrying = c2(cost - allow);
      let kind: 'writedown' | 'reversal'; let amount: number;
      if (nrv < carrying) { kind = 'writedown'; amount = c2(carrying - nrv); }
      else if (allow > 0 && nrv > carrying) { kind = 'reversal'; amount = c2(Math.min(allow, nrv - carrying)); }
      else throw new ValidationError(`لا حاجة لتعديل: صافي القيمة البيعية ${nrv.toFixed(2)} والقيمة الدفترية ${carrying.toFixed(2)}`);
      if (amount <= 0) throw new ValidationError('لا حاجة لتعديل');
      const lines = kind === 'writedown'
        ? [{ accountId: input.lossAccountId, debit: amount, credit: 0, lineMemo: 'خسارة تخفيض المخزون إلى صافي القيمة البيعية' }, { accountId: input.allowanceAccountId, debit: 0, credit: amount, lineMemo: 'مخصص تخفيض المخزون' }]
        : [{ accountId: input.allowanceAccountId, debit: amount, credit: 0, lineMemo: 'رد مخصص تخفيض المخزون' }, { accountId: input.lossAccountId, debit: 0, credit: amount, lineMemo: 'رد خسارة تخفيض المخزون' }];
      const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: date, memo: kind === 'writedown' ? 'تخفيض مخزون إلى صافي القيمة البيعية' : 'رد تخفيض مخزون', lines } as any, actorId, isPlatformAdmin, tx);
      const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
      const jid = (posted as any).id ?? draft.id;
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO inventory_nrv_writedowns (company_id, warehouse_id, item_id, kind, test_date, cost_before, nrv_total, est_selling_price, est_selling_costs, amount, basis, loss_account_id, allowance_account_id, journal_entry_id, created_by)
         VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [companyId, input.warehouseId, input.itemId, kind, date, cost, nrv, price, costs, amount, basis.slice(0, 2000), input.lossAccountId, input.allowanceAccountId, jid, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: kind === 'writedown' ? 'INVENTORY_NRV_WRITEDOWN' : 'INVENTORY_NRV_REVERSAL', entityType: 'inventory_nrv_writedowns', entityId: ins.rows[0].id, metadata: { itemId: input.itemId, amount, nrv } }, { executor: tx });
      return { id: ins.rows[0].id, kind, amount, costBefore: cost, nrvTotal: nrv, journalEntryId: jid };
    });
  }
}
export const defaultNrvService = new NrvService();
