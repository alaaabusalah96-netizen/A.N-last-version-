import type { DbExecutor } from '../db/types.js';

/**
 * Next draft reference (for example DRF-SINV-000007) from a global per-doc-type
 * Postgres sequence. Draft numbers are gap-tolerant and are never reused, so a
 * rolled-back or deleted draft simply burns its number; the official number is
 * allocated separately at posting time. nextval() is atomic and takes no row
 * lock, so concurrent drafts no longer serialize on accounting_sequences.
 */
export async function allocateDraftNo(executor: DbExecutor, companyId: string, docType: string, prefix: string): Promise<string> {
  let value: string;
  try {
    const res = await executor.query<{ value: string }>(
      `SELECT nextval($1::regclass)::text AS value`,
      [`draft_seq_${docType}`]
    );
    value = String(res.rows[0].value);
  } catch (err: any) {
    // 42P01 = sequence not created yet (migration 143 not applied). Fall back to the
    // atomic accounting_sequences counter (migration 013) so drafts never fail on deploy order.
    if (err?.code !== '42P01') throw err;
    const res = await executor.query<{ allocated: string }>(
      `INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
       VALUES ($1, $2, $3, 2, NOW())
       ON CONFLICT (company_id, doc_type) DO UPDATE
       SET next_value = accounting_sequences.next_value + 1, updated_at = NOW()
       RETURNING next_value - 1 AS allocated`,
      [companyId, `draft:${docType}`, prefix]
    );
    value = String(res.rows[0].allocated);
  }
  return `${prefix}-${value.padStart(6, '0')}`;
}
