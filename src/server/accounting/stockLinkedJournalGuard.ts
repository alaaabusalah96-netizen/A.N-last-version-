import { withTenantTransaction } from '../db/transactionManager.js';
import { ValidationError } from '../http/errors.js';

/**
 * A manual journal reversal only swaps debit and credit. If the entry was created by a stock
 * document or a stock valuation movement, the quantity and the stock value would stay as they were
 * and the stock subledger would no longer agree with the inventory account (A110/A111).
 * So the manual path refuses such entries until the stock side is reversed with them.
 */
export async function assertJournalNotStockLinked(companyId: string, entryId: string): Promise<void> {
  const r = await withTenantTransaction(companyId, (tx) =>
    tx.query<any>(
      `SELECT
         (SELECT d.doc_no FROM inv_stock_documents d WHERE d.company_id = $1 AND d.journal_entry_id = $2 LIMIT 1) AS doc_no,
         (SELECT count(*)::int FROM inv_valuation_movements v WHERE v.company_id = $1 AND v.journal_entry_id = $2) AS mov_count`,
      [companyId, entryId]
    )
  );
  const row = r.rows[0] || {};
  if (row.doc_no || Number(row.mov_count || 0) > 0) {
    const ref = row.doc_no ? ` (مستند المخزون ${row.doc_no})` : '';
    throw new ValidationError(
      `لا يمكن عكس هذا القيد يدويًا لأنه مرتبط بحركة مخزون${ref}. عكس القيد وحده يترك كمية المخزون وقيمته كما هي ويصبح رصيد المخزون مختلفًا عن الحساب. من شاشة المخزون > الحركات اضغط «عكس المستند» على سطر المستند، فيُعكس المخزون والقيمة والقيد معًا.`
    );
  }
}
