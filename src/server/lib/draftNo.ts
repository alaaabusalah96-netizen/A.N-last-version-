import type { DbExecutor } from '../db/types.js';

/**
 * Next sequential draft reference (for example DRF-SINV-000007) from accounting_sequences.
 * Must run inside the same tenant transaction as the draft insert so a rollback gives the number back.
 */
export async function allocateDraftNo(executor: DbExecutor, companyId: string, docType: string, prefix: string): Promise<string> {
  await executor.query(
    `INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
     VALUES ($1, $2, $3, 1, NOW())
     ON CONFLICT (company_id, doc_type) DO NOTHING`,
    [companyId, docType, prefix]
  );
  const res = await executor.query<{ prefix: string | null; next_value: string }>(
    `SELECT prefix, next_value FROM accounting_sequences WHERE company_id = $1 AND doc_type = $2 FOR UPDATE`,
    [companyId, docType]
  );
  const row = res.rows[0];
  const current = parseInt(row.next_value, 10);
  await executor.query(
    `UPDATE accounting_sequences SET next_value = $3, updated_at = NOW() WHERE company_id = $1 AND doc_type = $2`,
    [companyId, docType, current + 1]
  );
  return `${row.prefix || prefix}-${String(current).padStart(6, '0')}`;
}
