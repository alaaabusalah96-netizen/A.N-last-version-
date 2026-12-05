import { DbExecutor } from '../db/index.js';
import { allocateDraftNo } from '../lib/draftNo.js';
import { POSTED_COLLECTION_ALLOCATIONS_SQL } from './collectionAllocationSql.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { SalesInvoice, SalesInvoiceLine, CreateSalesInvoiceInput, CreateSalesInvoiceLineInput } from './salesTypes.js';
import { MONEY_SCALE, fromMinorUnits, toDecimal, toMinorUnits, toMoney } from '../lib/numeric.js';
import { toCalendarDate } from '../lib/calendarDate.js';

function divideHalfUp(numerator: bigint, divisor: bigint): bigint {
  if (numerator >= 0n) {
    return (numerator + divisor / 2n) / divisor;
  }
  return -((-numerator + divisor / 2n) / divisor);
}

export function multiplyToMinorUnits(
  a: unknown,
  aScale: number,
  b: unknown,
  bScale: number,
  targetScale: number = MONEY_SCALE
): bigint {
  const aUnits = toMinorUnits(a, aScale);
  const bUnits = toMinorUnits(b, bScale);
  const prod = aUnits * bUnits;
  const shift = aScale + bScale - targetScale;
  if (shift > 0) {
    return divideHalfUp(prod, 10n ** BigInt(shift));
  }
  if (shift < 0) {
    return prod * 10n ** BigInt(-shift);
  }
  return prod;
}

export function percentOfMinorUnits(baseUnits: bigint, ratePct: unknown): bigint {
  const rateUnits = toMinorUnits(ratePct, 2); // 15.00% -> 1500n
  if (rateUnits === 0n || baseUnits === 0n) return 0n;
  // baseUnits * rateUnits / (100 * 100)
  return divideHalfUp(baseUnits * rateUnits, 10000n);
}

export interface ComputedInvoiceTotals {
  subtotal: string;
  taxAmount: string;
  totalAmount: string;
  subtotalNum: number;
  taxAmountNum: number;
  totalAmountNum: number;
  lines: Array<
    CreateSalesInvoiceLineInput & {
      taxRate: number;
      discountRate: number;
      listPrice: number | null;
      lineSubtotal: string;
      taxAmount: string;
      lineTotal: string;
      lineNo: number;
    }
  >;
}

export function computeSalesInvoiceTotals(lines: CreateSalesInvoiceLineInput[]): ComputedInvoiceTotals {
  let subtotalUnits = 0n;
  let taxAmountUnits = 0n;

  const computedLines = lines.map((l, idx) => {
    const qty = l.qty;
    // The net price (after the line discount) is what gets stored as unit_price and posted.
    const discountRate = Number(toDecimal(l.discountRate ?? 0, 2));
    const listUnits = toMinorUnits(l.unitPrice, 4);
    const netUnits = discountRate > 0 ? listUnits - percentOfMinorUnits(listUnits, discountRate) : listUnits;
    const unitPrice = discountRate > 0 ? Number(fromMinorUnits(netUnits, 4)) : l.unitPrice;
    const lineSubUnits = multiplyToMinorUnits(qty, 4, unitPrice, 4, MONEY_SCALE);
    const taxRate = toDecimal(l.taxRate ?? 0, 2);
    const lineTaxUnits = percentOfMinorUnits(lineSubUnits, taxRate);
    const lineTotalUnits = lineSubUnits + lineTaxUnits;

    subtotalUnits += lineSubUnits;
    taxAmountUnits += lineTaxUnits;

    return {
      ...l,
      unitPrice,
      taxRate,
      discountRate,
      listPrice: discountRate > 0 ? l.unitPrice : null,
      lineSubtotal: fromMinorUnits(lineSubUnits, MONEY_SCALE),
      taxAmount: fromMinorUnits(lineTaxUnits, MONEY_SCALE),
      lineTotal: fromMinorUnits(lineTotalUnits, MONEY_SCALE),
      lineNo: idx + 1,
    };
  });

  const totalAmountUnits = subtotalUnits + taxAmountUnits;
  const subtotalStr = fromMinorUnits(subtotalUnits, MONEY_SCALE);
  const taxAmountStr = fromMinorUnits(taxAmountUnits, MONEY_SCALE);
  const totalAmountStr = fromMinorUnits(totalAmountUnits, MONEY_SCALE);

  return {
    subtotal: subtotalStr,
    taxAmount: taxAmountStr,
    totalAmount: totalAmountStr,
    subtotalNum: toMoney(subtotalStr),
    taxAmountNum: toMoney(taxAmountStr),
    totalAmountNum: toMoney(totalAmountStr),
    lines: computedLines,
  };
}

function mapHeaderRow(row: any): SalesInvoice {
  const subtotalUnits = toMinorUnits(row.subtotal ?? 0, MONEY_SCALE);
  const taxUnits = toMinorUnits(row.tax_amount ?? 0, MONEY_SCALE);
  const grossUnits = row.total_amount !== undefined && row.total_amount !== null
    ? toMinorUnits(row.total_amount, MONEY_SCALE)
    : subtotalUnits + taxUnits;

  const subtotal = toMoney(fromMinorUnits(subtotalUnits, MONEY_SCALE));
  const taxAmount = toMoney(fromMinorUnits(taxUnits, MONEY_SCALE));
  const totalAmount = toMoney(fromMinorUnits(grossUnits, MONEY_SCALE));
  const grossAmount = toMoney(fromMinorUnits(subtotalUnits + taxUnits, MONEY_SCALE));

  return {
    id: row.id,
    companyId: row.company_id,
    customerId: row.customer_id,
    customerCode: row.customer_code,
    customerNameAr: row.customer_name_ar,
    deliveryId: row.delivery_id || null,
    warehouseId: row.warehouse_id || null,
    deliveryNo: row.delivery_no || null,
    invoiceNo: row.invoice_no || null,
    draftNo: row.draft_no || null,
    invoiceDate: toCalendarDate(row.invoice_date),
    dueDate: row.due_date ? (toCalendarDate(row.due_date) || null) : null,
    status: row.status,
    subtotal,
    taxAmount,
    totalAmount,
    netAmount: subtotal,
    grossAmount,
    cogsAmount: row.cogs_amount !== undefined && row.cogs_amount !== null ? toMoney(row.cogs_amount) : undefined,
    cogsPostedAt: row.cogs_posted_at ? (row.cogs_posted_at instanceof Date ? row.cogs_posted_at.toISOString() : String(row.cogs_posted_at)) : null,
    memo: row.memo || null,
    journalEntryId: row.journal_entry_id || null,
    journalEntryNo: row.journal_entry_no || null,
    reversalJournalEntryId: row.reversal_journal_entry_id || null,
    cancelledAt: row.cancelled_at ? (row.cancelled_at instanceof Date ? row.cancelled_at.toISOString() : String(row.cancelled_at)) : null,
    cancelledBy: row.cancelled_by || null,
    cancellationReason: row.cancellation_reason || null,
    postedAt: row.posted_at ? (row.posted_at instanceof Date ? row.posted_at.toISOString() : String(row.posted_at)) : null,
    postedBy: row.posted_by || null,
    createdBy: row.created_by || null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

function mapLineRow(row: any): SalesInvoiceLine {
  const taxAmountUnits = toMinorUnits(row.tax_amount ?? 0, MONEY_SCALE);
  const lineTotalUnits = toMinorUnits(row.line_total ?? 0, MONEY_SCALE);
  const netUnits = lineTotalUnits - taxAmountUnits;

  return {
    id: row.id,
    invoiceId: row.invoice_id,
    companyId: row.company_id,
    itemId: row.item_id,
    itemCode: row.item_code,
    itemNameAr: row.item_name_ar,
    itemUom: row.item_uom,
    deliveryLineId: row.delivery_line_id || null,
    qty: toDecimal(row.qty ?? 0, 4),
    unitPrice: toDecimal(row.unit_price ?? 0, 4),
    taxRate: toDecimal(row.tax_rate ?? 0, 2),
    discountRate: toDecimal(row.discount_rate ?? 0, 2),
    listPrice: row.list_price !== undefined && row.list_price !== null ? toDecimal(row.list_price, 4) : null,
    taxAmount: toMoney(fromMinorUnits(taxAmountUnits, MONEY_SCALE)),
    lineTotal: toMoney(fromMinorUnits(lineTotalUnits, MONEY_SCALE)),
    netAmount: toMoney(fromMinorUnits(netUnits, MONEY_SCALE)),
    cogsCost: row.cogs_cost !== undefined && row.cogs_cost !== null ? toMoney(row.cogs_cost) : undefined,
    lineNo: parseInt(row.line_no, 10) || 1,
  };
}

export class SalesInvoiceRepository {
  async list(
    companyId: string,
    customExecutor?: DbExecutor,
    page?: { limit?: number; cursorCreatedAt?: string; cursorId?: string }
  ): Promise<SalesInvoice[]> {
    const run = async (executor: DbExecutor) => {
      // Keyset pagination: default page of 50 ordered by (created_at DESC, id DESC),
      // backed by idx_sales_invoices_company_created_id. The cursor is the last
      // row's (created_at, id) from the previous page.
      const limit = Math.min(Math.max(page?.limit ?? 50, 1), 200);
      const params: any[] = [companyId];
      let cursorClause = '';
      if (page?.cursorCreatedAt && page?.cursorId) {
        params.push(page.cursorCreatedAt, page.cursorId);
        cursorClause = `AND (i.created_at, i.id) < ($2::timestamptz, $3::uuid)`;
      }
      params.push(limit);
      const sql = `
        SELECT
          i.id, i.company_id, i.customer_id, i.delivery_id, i.warehouse_id, i.invoice_no, i.draft_no, i.invoice_date::text as invoice_date, i.due_date::text as due_date,
          i.status, i.subtotal, i.tax_amount, i.total_amount, i.cogs_amount, i.cogs_posted_at, i.memo, i.journal_entry_id,
          i.reversal_journal_entry_id, i.cancelled_at, i.cancelled_by, i.cancellation_reason,
          i.posted_at, i.posted_by, i.created_by, i.created_at, i.updated_at,
          c.code as customer_code, c.name_ar as customer_name_ar,
          d.delivery_no as delivery_no,
          je.entry_no as journal_entry_no
        FROM sales_invoices i
        INNER JOIN sales_customers c ON c.id = i.customer_id AND c.company_id = i.company_id
        LEFT JOIN sales_delivery_notes d ON d.id = i.delivery_id AND d.company_id = i.company_id
        LEFT JOIN journal_entries je ON je.id = i.journal_entry_id AND je.company_id = i.company_id
        WHERE i.company_id = $1
        ${cursorClause}
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT $${params.length}
      `;
      const res = await executor.query<any>(sql, params);
      return res.rows.map(mapHeaderRow);
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async findById(companyId: string, id: string, customExecutor?: DbExecutor): Promise<SalesInvoice | null> {
    const run = async (executor: DbExecutor) => {
      const headerSql = `
        SELECT 
          i.id, i.company_id, i.customer_id, i.delivery_id, i.warehouse_id, i.invoice_no, i.draft_no, i.invoice_date::text as invoice_date, i.due_date::text as due_date,
          i.status, i.subtotal, i.tax_amount, i.total_amount, i.cogs_amount, i.cogs_posted_at, i.memo, i.journal_entry_id,
          i.reversal_journal_entry_id, i.cancelled_at, i.cancelled_by, i.cancellation_reason,
          i.posted_at, i.posted_by, i.created_by, i.created_at, i.updated_at,
          c.code as customer_code, c.name_ar as customer_name_ar,
          d.delivery_no as delivery_no,
          je.entry_no as journal_entry_no
        FROM sales_invoices i
        INNER JOIN sales_customers c ON c.id = i.customer_id AND c.company_id = i.company_id
        LEFT JOIN sales_delivery_notes d ON d.id = i.delivery_id AND d.company_id = i.company_id
        LEFT JOIN journal_entries je ON je.id = i.journal_entry_id AND je.company_id = i.company_id
        WHERE i.company_id = $1 AND i.id = $2
      `;
      const res = await executor.query<any>(headerSql, [companyId, id]);
      if (res.rows.length === 0) return null;

      const header = mapHeaderRow(res.rows[0]);

      const linesSql = `
        SELECT 
          l.id, l.invoice_id, l.company_id, l.item_id, l.delivery_line_id, l.qty, l.unit_price,
          l.tax_rate, l.tax_amount, l.line_total, l.cogs_cost, l.line_no, l.list_price, l.discount_rate,
          i.code as item_code, i.name_ar as item_name_ar, i.uom as item_uom
        FROM sales_invoice_lines l
        INNER JOIN inv_items i ON i.id = l.item_id AND i.company_id = l.company_id
        WHERE l.company_id = $1 AND l.invoice_id = $2
        ORDER BY l.line_no ASC
      `;
      const linesRes = await executor.query<any>(linesSql, [companyId, id]);
      header.lines = linesRes.rows.map(mapLineRow);
      return header;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async findByIdForUpdate(companyId: string, id: string, executor: DbExecutor): Promise<{ id: string; status: string; totalAmount: number } | null> {
    const sql = `
      SELECT id, status, total_amount as "totalAmount"
      FROM sales_invoices
      WHERE company_id = $1 AND id = $2
      FOR UPDATE
    `;
    const res = await executor.query<any>(sql, [companyId, id]);
    if (res.rows.length === 0) return null;
    return {
      id: res.rows[0].id,
      status: res.rows[0].status,
      totalAmount: toMoney(res.rows[0].totalAmount ?? 0),
    };
  }

  async createDraft(companyId: string, input: CreateSalesInvoiceInput, actorUserId?: string, customExecutor?: DbExecutor): Promise<SalesInvoice> {
    const run = async (executor: DbExecutor) => {
      const computed = computeSalesInvoiceTotals(input.lines);

      const draftNo = await allocateDraftNo(executor, companyId, 'sales_invoice_draft', 'DRF-SINV');
      const headerSql = `
        INSERT INTO sales_invoices (
          company_id, customer_id, delivery_id, warehouse_id, invoice_date, due_date, memo,
          subtotal, tax_amount, total_amount, status, created_by, draft_no
        )
        VALUES ($1, $2, $3, $12, COALESCE($4::date, CURRENT_DATE), $5, $6, $7, $8, $9, 'draft', $10, $11)
        RETURNING id
      `;
      const headerRes = await executor.query<any>(headerSql, [
        companyId,
        input.customerId,
        input.deliveryId || null,
        input.invoiceDate || null,
        input.dueDate || null,
        input.memo?.trim() || null,
        computed.subtotal,
        computed.taxAmount,
        computed.totalAmount,
        actorUserId || null,
        draftNo,
        input.warehouseId || null,
      ]);
      const invoiceId = headerRes.rows[0].id;

      if (computed.lines.length > 0) {
        // One multi-row insert instead of one round trip per line (remote DB).
        const params: any[] = [companyId, invoiceId];
        const tuples: string[] = [];
        for (const line of computed.lines) {
          const o = params.length;
          params.push(
            line.itemId,
            line.deliveryLineId || null,
            line.qty,
            line.unitPrice,
            line.taxRate,
            line.taxAmount,
            line.lineTotal,
            line.lineNo,
            line.listPrice,
            line.discountRate
          );
          tuples.push(`($1, $2, $${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6}, $${o + 7}, $${o + 8}, $${o + 9}, $${o + 10})`);
        }
        await executor.query(
          `INSERT INTO sales_invoice_lines (
             company_id, invoice_id, item_id, delivery_line_id, qty, unit_price,
             tax_rate, tax_amount, line_total, line_no, list_price, discount_rate
           )
           VALUES ${tuples.join(', ')}`,
          params
        );
      }

      const created = await this.findById(companyId, invoiceId, executor);
      return created!;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  /**
   * QA-M3-02: point an invoice line at the delivery line that now carries its stock and cost.
   * Used when posting a direct invoice creates the delivery note inside the same transaction.
   */
  async linkLineToDelivery(
    companyId: string,
    invoiceLineId: string,
    deliveryLineId: string,
    executor: DbExecutor
  ): Promise<void> {
    await executor.query(
      `UPDATE sales_invoice_lines
          SET delivery_line_id = $3
        WHERE company_id = $1 AND id = $2 AND delivery_line_id IS NULL`,
      [companyId, invoiceLineId, deliveryLineId]
    );
  }

  async markPosted(
    companyId: string,
    id: string,
    invoiceNo: string,
    journalEntryId: string,
    postedBy?: string,
    customExecutor?: DbExecutor
  ): Promise<void> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        UPDATE sales_invoices
        SET
          status = 'posted',
          invoice_no = $3,
          journal_entry_id = $4,
          posted_at = NOW(),
          posted_by = $5,
          updated_at = NOW()
        WHERE company_id = $1 AND id = $2
      `;
      await executor.query(sql, [companyId, id, invoiceNo, journalEntryId, postedBy || null]);
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async markCancelled(
    companyId: string,
    id: string,
    reversalJournalEntryId: string,
    cancellationReason: string,
    cancelledBy?: string,
    customExecutor?: DbExecutor
  ): Promise<void> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        UPDATE sales_invoices
        SET
          status = 'cancelled',
          reversal_journal_entry_id = $3,
          cancellation_reason = $4,
          cancelled_at = NOW(),
          cancelled_by = $5,
          updated_at = NOW()
        WHERE company_id = $1 AND id = $2 AND status = 'posted'
      `;
      await executor.query(sql, [
        companyId,
        id,
        reversalJournalEntryId,
        cancellationReason,
        cancelledBy || null,
      ]);
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async delete(companyId: string, id: string, customExecutor?: DbExecutor): Promise<boolean> {
    const run = async (executor: DbExecutor) => {
      const sql = `DELETE FROM sales_invoices WHERE company_id = $1 AND id = $2 AND status = 'draft' RETURNING id`;
      const res = await executor.query<any>(sql, [companyId, id]);
      return res.rows.length > 0;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async listOutstandingInvoices(companyId: string, customerId?: string, customExecutor?: DbExecutor): Promise<any[]> {
    const run = async (executor: DbExecutor) => {
      const params: any[] = [companyId];
      let customerFilter = '';
      if (customerId) {
        params.push(customerId);
        customerFilter = 'AND i.customer_id = $2';
      }

      const sql = `
        SELECT 
          i.id as "invoiceId",
          i.invoice_no as "invoiceNo",
          i.invoice_date::text as "invoiceDate",
          i.due_date::text as "dueDate",
          i.customer_id as "customerId",
          c.code as "customerCode",
          c.name_ar as "customerNameAr",
          i.total_amount as "invoiceTotal",
          COALESCE(col.total, 0) as "collectedAmount",
          COALESCE(ret.total, 0) as "returnedAmount",
          COALESCE(adj.total, 0) as "adjustmentNet"
        FROM sales_invoices i
        INNER JOIN sales_customers c ON c.id = i.customer_id AND c.company_id = i.company_id
        LEFT JOIN (
          SELECT invoice_id, SUM(amount) as total
          FROM ${POSTED_COLLECTION_ALLOCATIONS_SQL} alloc
          GROUP BY invoice_id
        ) col ON col.invoice_id = i.id
        LEFT JOIN (
          SELECT invoice_id, SUM(total_amount) as total
          FROM sales_returns
          WHERE company_id = $1 AND status = 'posted'
          GROUP BY invoice_id
        ) ret ON ret.invoice_id = i.id
        LEFT JOIN (
          -- 5c: a posted customer adjustment note moves the invoice balance in its own direction
          SELECT sales_invoice_id AS invoice_id,
                 SUM(CASE WHEN direction = 'increase' THEN total_amount ELSE -total_amount END) as total
          FROM adjustment_notes
          WHERE company_id = $1 AND status = 'posted' AND party_type = 'customer'
          GROUP BY sales_invoice_id
        ) adj ON adj.invoice_id = i.id
        WHERE i.company_id = $1 AND i.status = 'posted' ${customerFilter}
        ORDER BY i.invoice_date ASC
      `;
      const res = await executor.query<any>(sql, params);
      return res.rows
        .map((r) => {
          const remaining = computeOutstandingRemaining(r.invoiceTotal, r.collectedAmount, r.returnedAmount, r.adjustmentNet);
          return {
            ...r,
            invoiceDate: toCalendarDate(r.invoiceDate),
            dueDate: r.dueDate ? (toCalendarDate(r.dueDate) || null) : null,
            invoiceTotal: toMoney(r.invoiceTotal ?? 0),
            collectedAmount: toMoney(r.collectedAmount ?? 0),
            returnedAmount: toMoney(r.returnedAmount ?? 0),
            adjustmentNet: toMoney(r.adjustmentNet ?? 0),
            remainingOpenAmount: toMoney(remaining),
          };
        })
        .filter((r) => Number(r.remainingOpenAmount) > 0);
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }
}

/**
 * 5c: THE ONE RULE for a customer's open balance on an invoice.
 *
 * Collections and returns reduce what is owed; a posted customer adjustment note moves it in the
 * direction it was posted (increase adds, decrease subtracts); the result never goes below zero.
 *
 * Every consumer must call this function instead of re-deriving the balance. Any new place that needs
 * an invoice's open amount - a report, a guard, a limit, a statement - adds its components to the SQL
 * and passes them here. Do not copy the arithmetic: five consumers already drifted apart once
 * (outstanding list, customer statement, collection allocation guard, credit-limit exposure, aging)
 * and each one disagreed with the ledger in its own way.
 */
export function computeOutstandingRemaining(
  invoiceTotal: unknown,
  collected: unknown,
  returned: unknown,
  adjustmentNet: unknown
): number {
  const toNum = (v: unknown) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const open = toNum(invoiceTotal) - toNum(collected) - toNum(returned) + toNum(adjustmentNet);
  const rounded = Math.round(open * 100) / 100;
  return rounded > 0 ? rounded : 0;
}

export const defaultSalesInvoiceRepository = new SalesInvoiceRepository();
