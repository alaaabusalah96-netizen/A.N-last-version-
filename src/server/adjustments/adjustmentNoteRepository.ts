import { DbExecutor } from '../db/index.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import type { AdjustmentDirection, AdjustmentPartyType } from './adjustmentNoteGuards.js';

export type AdjustmentNoteStatus = 'draft' | 'posted' | 'cancelled';

export interface AdjustmentNote {
  id: string;
  companyId: string;
  noteNo: string | null;
  direction: AdjustmentDirection;
  partyType: AdjustmentPartyType;
  customerId: string | null;
  supplierId: string | null;
  salesInvoiceId: string | null;
  supplierInvoiceId: string | null;
  noteDate: string;
  reason: string;
  netAmount: string;
  taxAmount: string;
  totalAmount: string;
  status: AdjustmentNoteStatus;
  journalEntryId: string | null;
  createdAt: string;
}

export interface CreateAdjustmentNoteData {
  direction: AdjustmentDirection;
  partyType: AdjustmentPartyType;
  customerId?: string | null;
  supplierId?: string | null;
  salesInvoiceId?: string | null;
  supplierInvoiceId?: string | null;
  noteDate: string;
  reason: string;
  netAmount: string;
  taxAmount: string;
  totalAmount: string;
  createdBy?: string | null;
}

const COLS = `id, company_id, note_no, direction, party_type, customer_id, supplier_id,
  sales_invoice_id, supplier_invoice_id, note_date::text AS note_date, reason,
  net_amount::text AS net_amount, tax_amount::text AS tax_amount, total_amount::text AS total_amount,
  status, journal_entry_id, created_at`;

function mapRow(row: any): AdjustmentNote {
  return {
    id: row.id,
    companyId: row.company_id,
    noteNo: row.note_no || null,
    direction: row.direction,
    partyType: row.party_type,
    customerId: row.customer_id || null,
    supplierId: row.supplier_id || null,
    salesInvoiceId: row.sales_invoice_id || null,
    supplierInvoiceId: row.supplier_invoice_id || null,
    noteDate: row.note_date,
    reason: row.reason,
    netAmount: row.net_amount,
    taxAmount: row.tax_amount,
    totalAmount: row.total_amount,
    status: row.status,
    journalEntryId: row.journal_entry_id || null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export class AdjustmentNoteRepository {
  async list(companyId: string, customExecutor?: DbExecutor): Promise<AdjustmentNote[]> {
    const run = async (executor: DbExecutor) => {
      const res = await executor.query<any>(
        `SELECT ${COLS} FROM adjustment_notes WHERE company_id = $1 ORDER BY created_at DESC`,
        [companyId]
      );
      return res.rows.map(mapRow);
    };
    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async findById(companyId: string, id: string, customExecutor?: DbExecutor): Promise<AdjustmentNote | null> {
    const run = async (executor: DbExecutor) => {
      const res = await executor.query<any>(
        `SELECT ${COLS} FROM adjustment_notes WHERE company_id = $1 AND id = $2`,
        [companyId, id]
      );
      return res.rows.length === 0 ? null : mapRow(res.rows[0]);
    };
    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  /** Locks the note row so two concurrent posts of the same note cannot both create a journal entry. */
  async findByIdForUpdate(companyId: string, id: string, executor: DbExecutor): Promise<AdjustmentNote | null> {
    const res = await executor.query<any>(
      `SELECT ${COLS} FROM adjustment_notes WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, id]
    );
    return res.rows.length === 0 ? null : mapRow(res.rows[0]);
  }

  async createDraft(
    companyId: string,
    data: CreateAdjustmentNoteData,
    executor: DbExecutor
  ): Promise<AdjustmentNote> {
    const res = await executor.query<any>(
      `INSERT INTO adjustment_notes
        (company_id, direction, party_type, customer_id, supplier_id, sales_invoice_id, supplier_invoice_id,
         note_date, reason, net_amount, tax_amount, total_amount, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING ${COLS}`,
      [
        companyId,
        data.direction,
        data.partyType,
        data.customerId ?? null,
        data.supplierId ?? null,
        data.salesInvoiceId ?? null,
        data.supplierInvoiceId ?? null,
        data.noteDate,
        data.reason,
        data.netAmount,
        data.taxAmount,
        data.totalAmount,
        data.createdBy ?? null,
      ]
    );
    return mapRow(res.rows[0]);
  }

  /**
   * Sum of the amounts already adjusted on one invoice, by direction. Only posted notes count:
   * a draft can still be changed or thrown away, so it must not consume the invoice's remaining room.
   */
  async sumPostedByInvoice(
    companyId: string,
    params: {
      partyType: AdjustmentPartyType;
      invoiceId: string;
      direction: AdjustmentDirection;
      excludeNoteId?: string | null;
    },
    executor: DbExecutor
  ): Promise<string> {
    const column = params.partyType === 'customer' ? 'sales_invoice_id' : 'supplier_invoice_id';
    const res = await executor.query<any>(
      `SELECT COALESCE(SUM(total_amount), 0)::text AS total
       FROM adjustment_notes
       WHERE company_id = $1 AND ${column} = $2 AND direction = $3 AND status = 'posted'
         AND ($4::uuid IS NULL OR id <> $4::uuid)`,
      [companyId, params.invoiceId, params.direction, params.excludeNoteId ?? null]
    );
    return res.rows[0]?.total ?? '0';
  }

  async markPosted(
    companyId: string,
    id: string,
    noteNo: string,
    journalEntryId: string,
    actorUserId: string | null,
    executor: DbExecutor
  ): Promise<AdjustmentNote> {
    const res = await executor.query<any>(
      `UPDATE adjustment_notes
          SET status = 'posted', note_no = $3, journal_entry_id = $4, posted_at = now(), posted_by = $5, updated_at = now()
        WHERE company_id = $1 AND id = $2 AND status = 'draft'
        RETURNING ${COLS}`,
      [companyId, id, noteNo, journalEntryId, actorUserId]
    );
    if (res.rows.length === 0) {
      throw new Error('ADJUSTMENT_NOTE_NOT_DRAFT: only a draft adjustment note can be posted');
    }
    return mapRow(res.rows[0]);
  }

  /** Only a draft can be deleted; a posted note is corrected by an opposite note, never removed. */
  async deleteDraft(companyId: string, id: string, executor: DbExecutor): Promise<boolean> {
    const res = await executor.query<any>(
      `DELETE FROM adjustment_notes WHERE company_id = $1 AND id = $2 AND status = 'draft'`,
      [companyId, id]
    );
    return (res.rowCount ?? 0) > 0;
  }
}

export const defaultAdjustmentNoteRepository = new AdjustmentNoteRepository();
