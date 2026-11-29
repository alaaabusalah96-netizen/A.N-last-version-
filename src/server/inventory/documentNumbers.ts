import { DbExecutor } from '../db/types.js';

/** Where the user-facing number of each source document lives. Fixed names, never user input. */
const SOURCE_NUMBER_TABLES: Record<string, { table: string; column: string }> = {
  GRN: { table: 'purch_grn', column: 'grn_no' },
  SUPPLIER_INVOICE_PPV: { table: 'purch_supplier_invoices', column: 'invoice_no' },
  PURCHASE_RETURN: { table: 'purch_returns', column: 'return_no' },
  SALES_DELIVERY: { table: 'sales_delivery_notes', column: 'delivery_no' },
  SALES_RETURN: { table: 'sales_returns', column: 'return_no' },
};

type Row = Record<string, any>;

/**
 * Read-only. Adds the document numbers the screens need instead of ids:
 * sourceNo / originSourceNo (number of the source document, when that type has one) and journalEntryNo.
 * One query per source type present plus one for journal entries, whatever the row count.
 */
export async function attachDocumentNumbers(executor: DbExecutor, companyId: string, rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  const idsByType = new Map<string, Set<string>>();
  const jeIds = new Set<string>();
  const want = (type: unknown, id: unknown) => {
    if (typeof type !== 'string' || typeof id !== 'string' || !SOURCE_NUMBER_TABLES[type]) return;
    if (!idsByType.has(type)) idsByType.set(type, new Set());
    idsByType.get(type)!.add(id);
  };
  for (const r of rows) {
    want(r.sourceType, r.sourceId);
    want(r.originSourceType, r.originSourceId);
    if (typeof r.journalEntryId === 'string') jeIds.add(r.journalEntryId);
  }
  const nos = new Map<string, string>();
  for (const [type, ids] of idsByType) {
    const { table, column } = SOURCE_NUMBER_TABLES[type];
    const res = await executor.query<any>(
      `SELECT id, ${column} AS no FROM ${table} WHERE company_id = $1 AND id = ANY($2::uuid[]);`,
      [companyId, [...ids]]
    );
    for (const x of res.rows) if (x.no) nos.set(`${type}:${x.id}`, String(x.no));
  }
  const jes = new Map<string, string>();
  if (jeIds.size > 0) {
    const res = await executor.query<any>(
      `SELECT id, entry_no AS no FROM journal_entries WHERE company_id = $1 AND id = ANY($2::uuid[]);`,
      [companyId, [...jeIds]]
    );
    for (const x of res.rows) if (x.no) jes.set(x.id, String(x.no));
  }
  for (const r of rows) {
    r.sourceNo = nos.get(`${r.sourceType}:${r.sourceId}`) ?? null;
    if (r.originSourceType || r.originSourceId) r.originSourceNo = nos.get(`${r.originSourceType}:${r.originSourceId}`) ?? null;
    if (r.journalEntryId !== undefined) r.journalEntryNo = r.journalEntryId ? jes.get(r.journalEntryId) ?? null : null;
  }
}
