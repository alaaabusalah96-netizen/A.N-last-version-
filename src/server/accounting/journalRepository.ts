import { DbExecutor } from '../db/types.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { JournalEntry, JournalLine, CreateJournalLineInput } from './journalTypes.js';
import { toDecimal } from '../lib/numeric.js';
import { toCalendarDate } from '../lib/calendarDate.js';

export class JournalRepository {
  /**
   * Allocate the next monotonic sequence number for a document type (e.g. 'journal_entry').
   * Uses SELECT ... FOR UPDATE within a tenant transaction to prevent race conditions or duplicate numbers.
   */
  async allocateSequenceNumber(
    companyId: string,
    docType: string,
    prefix: string = 'JE',
    customExecutor?: DbExecutor
  ): Promise<string> {
    const run = async (executor: DbExecutor) => {
      // Atomic transactional counter: one statement, no SELECT ... FOR UPDATE round trip.
      // Honest limitation: in PostgreSQL the row lock taken by this UPDATE is held until
      // COMMIT, so postings of the same (company_id, doc_type) still serialize for the
      // remaining duration of the posting transaction. That serialization is inherent to
      // gapless posted numbers; drafts use gap-tolerant sequences instead. The gain here is
      // removing the extra lock+COUNT round trip and the company-wide advisory lock.
      const res = await executor.query<{ prefix: string | null; allocated: string }>(
        `INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
         VALUES ($1, $2, $3, 2, NOW())
         ON CONFLICT (company_id, doc_type) DO UPDATE
         SET next_value = accounting_sequences.next_value + 1, updated_at = NOW()
         RETURNING prefix, next_value - 1 AS allocated`,
        [companyId, docType, prefix]
      );

      const row = res.rows[0];
      const activePrefix = row.prefix || prefix;
      const paddedNumber = String(parseInt(row.allocated, 10)).padStart(6, '0');
      return `${activePrefix}-${paddedNumber}`;
    };

    if (customExecutor) {
      return await run(customExecutor);
    }
    return await withTenantTransaction(companyId, run);
  }

  /**
   * Create a draft journal entry and its child lines atomically.
   */
  /**
   * Create a draft journal entry and its child lines atomically.
   */
  async createDraft(
    companyId: string,
    entryDate: string,
    memo: string | null,
    lines: CreateJournalLineInput[],
    actorId?: string,
    orgUnitId?: string | null,
    customExecutor?: DbExecutor
  ): Promise<JournalEntry> {
    const run = async (executor: DbExecutor) => {
      const entrySql = `
        INSERT INTO journal_entries (company_id, entry_date, memo, status, created_by, org_unit_id, created_at, framework_code, country_code, profile_id)
        SELECT $1, $2::date, $3, 'draft', $4, $5, NOW(), p.framework_code, p.country_code, p.id
        FROM (SELECT 1) one
        LEFT JOIN LATERAL (
          SELECT id, framework_code, country_code FROM company_accounting_profiles
          WHERE company_id = $1 AND valid_from <= $2::date ORDER BY valid_from DESC LIMIT 1
        ) p ON true
        RETURNING 
          id, 
          company_id as "companyId", 
          entry_date::text as "entryDate", 
          entry_no as "entryNo",
          memo, 
          status, 
          period_id as "periodId",
          posted_at as "postedAt",
          posted_by as "postedBy",
          reversed_by_entry_id as "reversedByEntryId",
          org_unit_id as "orgUnitId",
          framework_code as "frameworkCode",
          country_code as "countryCode",
          created_by as "createdBy", 
          created_at as "createdAt"
      `;
      const entryRes = await executor.query<JournalEntry>(entrySql, [
        companyId,
        entryDate,
        memo,
        actorId || null,
        orgUnitId || null,
      ]);
      const entry = {
        ...entryRes.rows[0],
        entryDate: toCalendarDate(entryRes.rows[0].entryDate),
      };

      // إدراج كل الأسطر في جملة واحدة (جولة شبكية واحدة بدل جولة لكل سطر)
      let insertedLines: JournalLine[] = [];
      if (lines.length > 0) {
        const params: unknown[] = [companyId, entry.id, orgUnitId || null];
        const values: string[] = [];
        for (const line of lines) {
          const base = params.length;
          params.push(line.accountId, line.debit, line.credit, line.lineMemo || null, line.costCenterId || null);
          values.push(`($1, $2, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $3, $${base + 5})`);
        }
        const lineRes = await executor.query<JournalLine>(
          `INSERT INTO journal_lines (company_id, entry_id, account_id, debit, credit, line_memo, org_unit_id, cost_center_id)
           VALUES ${values.join(', ')}
           RETURNING
             id,
             company_id as "companyId",
             entry_id as "entryId",
             account_id as "accountId",
             debit::text as "debit",
             credit::text as "credit",
             line_memo as "lineMemo",
             cost_center_id as "costCenterId"`,
          params
        );
        insertedLines = lineRes.rows;
      }

      entry.lines = insertedLines;
      return entry;
    };

    if (customExecutor) {
      return await run(customExecutor);
    }
    return await withTenantTransaction(companyId, run);
  }

  /**
   * Find a journal entry by ID with optional row locking FOR UPDATE.
   */
  async findById(
    companyId: string,
    entryId: string,
    customExecutor?: DbExecutor,
    forUpdate: boolean = false
  ): Promise<JournalEntry | null> {
    const run = async (executor: DbExecutor) => {
      const entrySql = `
        SELECT 
          e.id, 
          e.company_id as "companyId", 
          e.entry_date::text as "entryDate", 
          e.entry_no as "entryNo",
          e.memo, 
          e.status, 
          e.period_id as "periodId",
          e.posted_at as "postedAt",
          e.posted_by as "postedBy",
          e.reversed_by_entry_id as "reversedByEntryId",
          e.org_unit_id as "orgUnitId",
          o.code as "orgUnitCode",
          o.name_ar as "orgUnitNameAr",
          e.framework_code as "frameworkCode",
          e.country_code as "countryCode",
          e.created_by as "createdBy", 
          e.created_at as "createdAt"
        FROM journal_entries e
        LEFT JOIN org_units o ON e.org_unit_id = o.id
        WHERE e.id = $1 AND e.company_id = $2
        ${forUpdate ? 'FOR UPDATE OF e' : ''}
      `;
      const res = await executor.query<JournalEntry>(entrySql, [entryId, companyId]);
      if (res.rows.length === 0) return null;

      const entry = {
        ...res.rows[0],
        entryDate: toCalendarDate(res.rows[0].entryDate),
      };

      const linesSql = `
        SELECT 
          l.id, 
          l.company_id as "companyId", 
          l.entry_id as "entryId", 
          l.account_id as "accountId", 
          l.debit::text as "debit", 
          l.credit::text as "credit", 
          l.line_memo as "lineMemo",
          l.cost_center_id as "costCenterId",
          a.code as "accountCode",
          a.name_ar as "accountNameAr"
        FROM journal_lines l
        LEFT JOIN accounts a ON l.account_id = a.id
        WHERE l.entry_id = $1 AND l.company_id = $2
        ORDER BY l.debit DESC, l.credit DESC
      `;
      const linesRes = await executor.query<JournalLine>(linesSql, [entryId, companyId]);
      entry.lines = linesRes.rows.map((r: any) => ({
        ...r,
        debit: toDecimal(r.debit, 2),
        credit: toDecimal(r.credit, 2),
      }));
      return entry;
    };

    if (customExecutor) {
      return await run(customExecutor);
    }
    return await withTenantTransaction(companyId, run);
  }

  /**
   * Find a journal entry by ID locked FOR UPDATE inside a transaction.
   */
  async findByIdForUpdate(
    companyId: string,
    entryId: string,
    customExecutor?: DbExecutor
  ): Promise<JournalEntry | null> {
    return await this.findById(companyId, entryId, customExecutor, true);
  }

  /**
   * List journal entries for a company with optional orgUnitId filter.
   */
  async list(
    companyId: string,
    limit: number = 50,
    offset: number = 0,
    orgUnitId?: string,
    customExecutor?: DbExecutor,
    cursor?: { createdAt: string; id: string } | null
  ): Promise<JournalEntry[]> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        SELECT 
          e.id, 
          e.company_id as "companyId", 
          e.entry_date::text as "entryDate", 
          e.entry_no as "entryNo",
          e.memo, 
          e.status, 
          e.period_id as "periodId",
          e.posted_at as "postedAt",
          e.posted_by as "postedBy",
          e.reversed_by_entry_id as "reversedByEntryId",
          e.org_unit_id as "orgUnitId",
          o.code as "orgUnitCode",
          o.name_ar as "orgUnitNameAr",
          e.framework_code as "frameworkCode",
          e.country_code as "countryCode",
          e.created_by as "createdBy", 
          e.created_at as "createdAt"
        FROM journal_entries e
        LEFT JOIN org_units o ON e.org_unit_id = o.id
        WHERE e.company_id = $1 AND ($4::uuid IS NULL OR e.org_unit_id = $4::uuid)
          AND ($5::timestamptz IS NULL OR (e.created_at, e.id) < ($5::timestamptz, $6::uuid))
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT $2 OFFSET $3
      `;
      const res = await executor.query<JournalEntry>(sql, [
        companyId,
        limit,
        cursor ? 0 : offset,
        orgUnitId || null,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
      ]);
      return res.rows.map((r) => ({
        ...r,
        entryDate: toCalendarDate(r.entryDate),
      }));
    };

    if (customExecutor) {
      return await run(customExecutor);
    }
    return await withTenantTransaction(companyId, run);
  }

  /**
   * Mark an entry as posted, setting entry_no, posted_at, posted_by, period_id, and status='posted'.
   */
  async updateStatusToPosted(
    companyId: string,
    entryId: string,
    entryNo: string,
    actorId: string,
    periodId?: string | null,
    customExecutor?: DbExecutor
  ): Promise<boolean> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        UPDATE journal_entries
        SET 
          status = 'posted',
          entry_no = $3,
          posted_at = NOW(),
          posted_by = $4,
          period_id = COALESCE($5::uuid, period_id)
        WHERE id = $1 AND company_id = $2 AND status = 'draft'
      `;
      const res = await executor.query(sql, [entryId, companyId, entryNo, actorId, periodId || null]);
      return (res.rowCount ?? 0) === 1;
    };

    if (customExecutor) {
      return await run(customExecutor);
    }
    return await withTenantTransaction(companyId, run);
  }

  /**
   * Link an original posted entry to its reversing entry (via reversed_by_entry_id).
   */
  async linkReversal(
    companyId: string,
    originalEntryId: string,
    reversingEntryId: string,
    customExecutor?: DbExecutor
  ): Promise<boolean> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        UPDATE journal_entries
        SET reversed_by_entry_id = $3
        WHERE id = $1 AND company_id = $2 AND status = 'posted' AND reversed_by_entry_id IS NULL
      `;
      const res = await executor.query(sql, [originalEntryId, companyId, reversingEntryId]);
      return (res.rowCount ?? 0) === 1;
    };

    if (customExecutor) {
      return await run(customExecutor);
    }
    return await withTenantTransaction(companyId, run);
  }
}

export const defaultJournalRepository = new JournalRepository();
