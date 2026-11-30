import { DbExecutor } from '../db/types.js';
import { ValidationError } from '../http/errors.js';

/** Documents that can carry a branch / org unit and pass it to their automatic journal entry. */
export type OrgUnitDocTable =
  | 'sales_delivery_notes' | 'sales_invoices' | 'sales_collections' | 'sales_returns'
  | 'purch_grn' | 'purch_supplier_invoices' | 'purch_returns' | 'purch_supplier_payments';

const TABLES: OrgUnitDocTable[] = [
  'sales_delivery_notes', 'sales_invoices', 'sales_collections', 'sales_returns',
  'purch_grn', 'purch_supplier_invoices', 'purch_returns', 'purch_supplier_payments',
];

/** The unit must exist in the company and be active. Arabic messages. */
export async function assertOrgUnitUsable(tx: DbExecutor, companyId: string, orgUnitId: string | null | undefined): Promise<void> {
  if (!orgUnitId) return;
  const r = await tx.query<any>('SELECT is_active FROM org_units WHERE company_id = $1 AND id = $2', [companyId, orgUnitId]);
  if (!r.rows[0]) throw new ValidationError('الفرع / الوحدة التنظيمية المحددة غير موجودة في هذه الشركة');
  if (!r.rows[0].is_active) throw new ValidationError('الفرع / الوحدة التنظيمية المحددة غير مفعّلة');
}

/** Store the explicit unit on a just-created document (same transaction). No-op when none is given. */
export async function setDocOrgUnit(tx: DbExecutor, companyId: string, table: OrgUnitDocTable, id: string, orgUnitId: string | null | undefined): Promise<void> {
  if (!orgUnitId) return;
  if (!TABLES.includes(table)) throw new Error('unsupported table');
  await assertOrgUnitUsable(tx, companyId, orgUnitId);
  await tx.query(`UPDATE ${table} SET org_unit_id = $3 WHERE company_id = $1 AND id = $2`, [companyId, id, orgUnitId]);
}

const WAREHOUSE_UNIT = (col: string) => `(SELECT w.org_unit_id FROM inv_warehouses w WHERE w.company_id = d.company_id AND w.id = d.${col})`;

/**
 * The branch for a document's automatic journal entry: the document's own unit, else its warehouse's unit,
 * else the unit of the document it came from (delivery -> invoice -> collection, GRN -> supplier invoice -> payment).
 * Returns null when nothing applies (old behaviour).
 */
export async function resolveDocOrgUnit(tx: DbExecutor, companyId: string, table: OrgUnitDocTable, id: string, depth = 0): Promise<string | null> {
  if (!TABLES.includes(table) || depth > 4) return null;
  const sel: Record<OrgUnitDocTable, string> = {
    sales_delivery_notes: `d.org_unit_id AS own, ${WAREHOUSE_UNIT('warehouse_id')} AS wh, NULL::uuid AS src`,
    purch_grn: `d.org_unit_id AS own, ${WAREHOUSE_UNIT('warehouse_id')} AS wh, NULL::uuid AS src`,
    purch_returns: `d.org_unit_id AS own, ${WAREHOUSE_UNIT('warehouse_id')} AS wh, NULL::uuid AS src`,
    sales_returns: `d.org_unit_id AS own, ${WAREHOUSE_UNIT('warehouse_id')} AS wh, d.invoice_id AS src`,
    sales_invoices: `d.org_unit_id AS own, NULL::uuid AS wh, d.delivery_id AS src`,
    sales_collections: `d.org_unit_id AS own, NULL::uuid AS wh, d.invoice_id AS src`,
    purch_supplier_payments: `d.org_unit_id AS own, NULL::uuid AS wh, d.invoice_id AS src`,
    purch_supplier_invoices: `d.org_unit_id AS own, NULL::uuid AS wh, NULL::uuid AS src`,
  };
  const r = await tx.query<any>(`SELECT ${sel[table]} FROM ${table} d WHERE d.company_id = $1 AND d.id = $2`, [companyId, id]);
  const row = r.rows[0];
  if (!row) return null;
  if (row.own) return row.own;
  if (row.wh) return row.wh;
  const next: Partial<Record<OrgUnitDocTable, OrgUnitDocTable>> = {
    sales_returns: 'sales_invoices', sales_invoices: 'sales_delivery_notes', sales_collections: 'sales_invoices', purch_supplier_payments: 'purch_supplier_invoices',
  };
  if (row.src && next[table]) return resolveDocOrgUnit(tx, companyId, next[table]!, row.src, depth + 1);
  if (table === 'purch_supplier_invoices') {
    // The unit of the receipts it invoices, only when they all agree.
    const u = await tx.query<any>(
      `SELECT DISTINCT COALESCE(g.org_unit_id, w.org_unit_id) AS u
         FROM purch_supplier_invoice_lines l
         JOIN purch_grn_lines gl ON gl.company_id = l.company_id AND gl.id = l.grn_line_id
         JOIN purch_grn g ON g.company_id = gl.company_id AND g.id = gl.grn_id
         LEFT JOIN inv_warehouses w ON w.company_id = g.company_id AND w.id = g.warehouse_id
        WHERE l.company_id = $1 AND l.invoice_id = $2`,
      [companyId, id]
    );
    if (u.rows.length === 1) return u.rows[0].u ?? null;
  }
  return null;
}
