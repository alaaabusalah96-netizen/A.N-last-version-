import { withTenantTransaction } from '../db/transactionManager.js';
import { BankAccountRepository, defaultBankAccountRepository } from './bankAccountRepository.js';
import { BankReconcileRepository, defaultBankReconcileRepository } from './bankReconcileRepository.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { ValidationError, NotFoundError, ConflictError } from '../http/errors.js';
import { isUuid } from '../http/validators.js';
import { toMinorUnits, fromMinorUnits } from '../lib/numeric.js';
import { normalizeBankReference, SQL_NORMALIZED_REFERENCE } from './bankReference.js';
import {
  assertValidCalendarDate,
  assertOptionalCalendarDate,
  resolveCompanyToday,
} from '../lib/calendarDate.js';
import {
  BankStatementLine,
  CreateBankStatementLineInput,
  BankReconciliationWorkspace,
  BankReconciliation,
} from './bankingTypes.js';

export class BankReconcileService {
  constructor(
    private accountRepo: BankAccountRepository = defaultBankAccountRepository,
    private reconRepo: BankReconcileRepository = defaultBankReconcileRepository,
    private auditService: AuditService = defaultAuditService
  ) {}

  async getWorkspace(
    companyId: string,
    bankAccountId: string,
    asOfDate?: string
  ): Promise<BankReconciliationWorkspace> {
    if (!companyId || !bankAccountId || !isUuid(bankAccountId)) {
      throw new ValidationError('معرف الحساب البنكي غير صالح');
    }
    const requestedAsOfDate = assertOptionalCalendarDate(asOfDate, 'asOfDate');

    return await withTenantTransaction(companyId, async (tx) => {
      const targetDate = requestedAsOfDate ?? (await resolveCompanyToday(companyId, tx));
      const bankAccount = await this.accountRepo.findById(companyId, bankAccountId, tx);
      if (!bankAccount) {
        throw new NotFoundError('الحساب البنكي غير موجود');
      }

      const [statementLines, bookMovements, reconciliations] = await Promise.all([
        this.reconRepo.listStatementLines(companyId, bankAccountId, targetDate, tx),
        this.reconRepo.listPostedGlMovements(
          companyId,
          bankAccount.glAccountId,
          bankAccountId,
          targetDate,
          tx
        ),
        this.reconRepo.listReconciliations(companyId, bankAccountId, tx),
      ]);

      let bookUnits = toMinorUnits(bankAccount.openingBalance, 2);
      let unmatchedBookUnits = BigInt(0);
      let unmatchedBookCount = 0;

      for (const m of bookMovements) {
        const net = toMinorUnits(m.debit, 2) - toMinorUnits(m.credit, 2);
        bookUnits += net;
        if (!m.isMatched) {
          unmatchedBookUnits += net;
          unmatchedBookCount++;
        }
      }

      let unmatchedStmtUnits = BigInt(0);
      let matchedCount = 0;
      let unmatchedStatementCount = 0;

      for (const sl of statementLines) {
        const net = toMinorUnits(sl.creditAmount, 2) - toMinorUnits(sl.debitAmount, 2);
        if (sl.status === 'matched') {
          matchedCount++;
        } else {
          unmatchedStmtUnits += net;
          unmatchedStatementCount++;
        }
      }

      return {
        bankAccount,
        asOfDate: targetDate,
        bookBalance: fromMinorUnits(bookUnits, 2),
        statementLines,
        bookMovements,
        unmatchedStatementNet: fromMinorUnits(unmatchedStmtUnits, 2),
        unmatchedBookNet: fromMinorUnits(unmatchedBookUnits, 2),
        matchedCount,
        unmatchedStatementCount,
        unmatchedBookCount,
        reconciliations,
      };
    });
  }

  async addStatementLines(
    companyId: string,
    bankAccountId: string,
    lines: CreateBankStatementLineInput[],
    actorId?: string
  ): Promise<BankStatementLine[]> {
    if (!companyId || !bankAccountId || !isUuid(bankAccountId)) {
      throw new ValidationError('معرف الحساب البنكي غير صالح');
    }
    if (!Array.isArray(lines) || lines.length === 0) {
      throw new ValidationError('يجب إدخال سطر واحد على الأقل من كشف الحساب البنكي');
    }
    if (lines.length > 500) {
      throw new ValidationError('الحد الأقصى 500 سطر فى الطلب الواحد، قسّم الكشف على أكثر من دفعة');
    }

    const sanitized: CreateBankStatementLineInput[] = lines.map((line, idx) => {
      const statementDate = assertValidCalendarDate(line.statementDate, `السطر ${idx + 1} - تاريخ الكشف`);
      const valueDate = line.valueDate ? assertValidCalendarDate(line.valueDate, `السطر ${idx + 1} - تاريخ القيمة`) : null;
      if (!line.description || typeof line.description !== 'string' || line.description.trim() === '') {
        throw new ValidationError(`السطر ${idx + 1}: البيان مطلوب`);
      }
      const debitUnits = toMinorUnits(line.debitAmount ?? 0, 2);
      const creditUnits = toMinorUnits(line.creditAmount ?? 0, 2);
      if (debitUnits < BigInt(0) || creditUnits < BigInt(0)) {
        throw new ValidationError(`السطر ${idx + 1}: المبالغ لا يمكن أن تكون سالبة`);
      }
      if ((debitUnits > BigInt(0) && creditUnits > BigInt(0)) || (debitUnits === BigInt(0) && creditUnits === BigInt(0))) {
        throw new ValidationError(`السطر ${idx + 1}: يجب إدخال قيمة في السحب (المدين) أو الإيداع (الدائن) فقط`);
      }
      return {
        statementDate,
        valueDate,
        reference: normalizeBankReference(line.reference),
        description: line.description.trim(),
        debitAmount: fromMinorUnits(debitUnits, 2),
        creditAmount: fromMinorUnits(creditUnits, 2),
      };
    });

    return await withTenantTransaction(companyId, async (tx) => {
      const bankAccount = await this.accountRepo.findById(companyId, bankAccountId, tx);
      if (!bankAccount) {
        throw new NotFoundError('الحساب البنكي غير موجود');
      }
      if (!bankAccount.isActive) {
        throw new ValidationError('لا يمكن إضافة حركات كشف لحساب بنكي غير نشط');
      }

      // Duplicate-import guard: lines that carry a bank reference are treated as identical when
      // account, date, reference, debit and credit all match (an existing line or inside this batch).
      // A duplicate always shares the statement date, so the lock is taken per distinct statement
      // date in this batch instead of once for the whole account: two imports for the same account
      // now run concurrently as long as their date ranges do not overlap. Dates are locked in
      // sorted order so two batches with overlapping ranges can never deadlock each other.
      const lockDates = [...new Set(sanitized.map((l) => l.statementDate))].sort();
      for (const d of lockDates) {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`bank_stmt_import:${companyId}:${bankAccountId}:${d}`]);
      }
      const seenKeys = new Set<string>();
      for (let i = 0; i < sanitized.length; i++) {
        const l = sanitized[i];
        const ref = l.reference ?? '';
        if (!ref) continue;
        const key = [l.statementDate, ref, l.debitAmount, l.creditAmount].join('|');
        if (seenKeys.has(key)) {
          throw new ConflictError(`السطر ${i + 1}: مرجع الكشف "${ref}" مكرر داخل نفس الملف`);
        }
        seenKeys.add(key);
        const dup = await tx.query<any>(
          `SELECT 1 FROM fin_bank_statement_lines
            WHERE company_id = $1 AND bank_account_id = $2 AND statement_date = $3::date
              AND ${SQL_NORMALIZED_REFERENCE('reference')} = $4 AND debit_amount = $5::numeric AND credit_amount = $6::numeric
            LIMIT 1`,
          [companyId, bankAccountId, l.statementDate, ref, l.debitAmount, l.creditAmount]
        );
        if ((dup.rows?.length ?? 0) > 0) {
          throw new ConflictError(`السطر ${i + 1}: سطر الكشف بالمرجع "${ref}" مستورد من قبل لنفس الحساب`);
        }
      }

      const created = await this.reconRepo.insertStatementLines(
        companyId,
        bankAccountId,
        sanitized,
        actorId || null,
        tx
      );

      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'BANK_STATEMENT_IMPORT',
          entityType: 'fin_bank_accounts',
          entityId: bankAccountId,
          metadata: {
            linesCount: created.length,
          },
        },
        { executor: tx }
      );

      return created;
    });
  }

  async matchStatementLine(
    companyId: string,
    bankAccountId: string,
    statementLineId: string,
    journalLineId: string,
    actorId?: string
  ): Promise<BankStatementLine> {
    if (!companyId || !isUuid(bankAccountId) || !isUuid(statementLineId) || !isUuid(journalLineId)) {
      throw new ValidationError('المعرفات المرسلة للمطابقة غير صالحة');
    }

    return await withTenantTransaction(companyId, async (tx) => {
      const bankAccount = await this.accountRepo.findById(companyId, bankAccountId, tx);
      if (!bankAccount) {
        throw new NotFoundError('الحساب البنكي غير موجود');
      }

      const stmtLine = await this.reconRepo.findStatementLineForUpdate(companyId, statementLineId, tx);
      if (!stmtLine || stmtLine.bankAccountId !== bankAccountId) {
        throw new NotFoundError('سطر كشف الحساب غير موجود ضمن هذا الحساب البنكي');
      }
      if (stmtLine.reconciliationId) {
        throw new ValidationError('لا يمكن تعديل مطابقة سطر مرتبط بتسوية معتمدة مسبقاً');
      }
      if (stmtLine.status === 'matched') {
        throw new ConflictError('سطر كشف الحساب مطابق مسبقاً');
      }

      const glLine = await this.reconRepo.findPostedGlLineForBank(
        companyId,
        bankAccount.glAccountId,
        journalLineId,
        tx
      );
      if (!glLine) {
        throw new NotFoundError('سطر القيد المحاسبي المرحل غير موجود أو لا يخص حساب الأستاذ الخاص بهذا البنك');
      }

      const alreadyMatched = await this.reconRepo.findMatchedByJournalLine(companyId, journalLineId, tx);
      if (alreadyMatched) {
        throw new ConflictError('سطر القيد المحاسبي مطابق مسبقاً مع حركة بنكية أخرى');
      }

      // Statement credit (deposit) -> GL debit (inflow). Statement debit (withdrawal) -> GL credit (outflow).
      const stmtNet = toMinorUnits(stmtLine.creditAmount, 2) - toMinorUnits(stmtLine.debitAmount, 2);
      const glNet = toMinorUnits(glLine.debit, 2) - toMinorUnits(glLine.credit, 2);

      if (stmtNet !== glNet) {
        throw new ValidationError(
          `تعارض في القيمة أو الاتجاه بين سطر الكشف (${fromMinorUnits(stmtNet, 2)}) وحركة الدفتر (${fromMinorUnits(glNet, 2)}).`
        );
      }

      const updated = await this.reconRepo.setStatementLineMatch(
        companyId,
        statementLineId,
        journalLineId,
        actorId || null,
        tx
      );

      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'BANK_STATEMENT_MATCH',
          entityType: 'fin_bank_statement_lines',
          entityId: statementLineId,
          metadata: {
            bankAccountId,
            journalLineId,
            amount: fromMinorUnits(stmtNet < BigInt(0) ? -stmtNet : stmtNet, 2),
          },
        },
        { executor: tx }
      );

      return updated;
    });
  }

  async unmatchStatementLine(
    companyId: string,
    bankAccountId: string,
    statementLineId: string,
    actorId?: string
  ): Promise<BankStatementLine> {
    if (!companyId || !isUuid(bankAccountId) || !isUuid(statementLineId)) {
      throw new ValidationError('المعرفات المرسلة غير صالحة');
    }

    return await withTenantTransaction(companyId, async (tx) => {
      const stmtLine = await this.reconRepo.findStatementLineForUpdate(companyId, statementLineId, tx);
      if (!stmtLine || stmtLine.bankAccountId !== bankAccountId) {
        throw new NotFoundError('سطر كشف الحساب غير موجود ضمن هذا الحساب البنكي');
      }
      if (stmtLine.reconciliationId) {
        throw new ValidationError('لا يمكن فك مطابقة سطر مغلق ضمن تسوية معتمدة');
      }
      if (stmtLine.status === 'unmatched') {
        throw new ValidationError('سطر كشف الحساب غير مطابق بالفعل');
      }

      const updated = await this.reconRepo.setStatementLineMatch(
        companyId,
        statementLineId,
        null,
        actorId || null,
        tx
      );

      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'BANK_STATEMENT_UNMATCH',
          entityType: 'fin_bank_statement_lines',
          entityId: statementLineId,
          metadata: { bankAccountId },
        },
        { executor: tx }
      );

      return updated;
    });
  }

  async completeReconciliation(
    companyId: string,
    bankAccountId: string,
    input: { statementEndDate: string; statementEndingBalance: string | number; memo?: string | null },
    actorId?: string,
    actorRole?: string
  ): Promise<BankReconciliation> {
    if (!companyId || !isUuid(bankAccountId)) {
      throw new ValidationError('معرف الحساب البنكي غير صالح');
    }
    const endDate = assertValidCalendarDate(input.statementEndDate, 'تاريخ نهاية كشف الحساب');
    if (input.statementEndingBalance === undefined || input.statementEndingBalance === null || String(input.statementEndingBalance).trim() === '') {
      throw new ValidationError('الرصيد الختامي بكشف البنك مطلوب');
    }
    const stmtEndUnits = toMinorUnits(input.statementEndingBalance, 2);

    return await withTenantTransaction(companyId, async (tx) => {
      const bankAccount = await this.accountRepo.lockForUpdate(companyId, bankAccountId, tx);
      if (!bankAccount) {
        throw new NotFoundError('الحساب البنكي غير موجود');
      }

      const [statementLines, bookMovements] = await Promise.all([
        this.reconRepo.listStatementLines(companyId, bankAccountId, endDate, tx),
        this.reconRepo.listPostedGlMovements(companyId, bankAccount.glAccountId, bankAccountId, endDate, tx),
      ]);

      let bookUnits = toMinorUnits(bankAccount.openingBalance, 2);
      let unmatchedBookUnits = BigInt(0);
      for (const m of bookMovements) {
        const net = toMinorUnits(m.debit, 2) - toMinorUnits(m.credit, 2);
        bookUnits += net;
        if (!m.isMatched) {
          unmatchedBookUnits += net;
        }
      }

      let unmatchedStmtUnits = BigInt(0);
      for (const sl of statementLines) {
        if (sl.status !== 'matched') {
          unmatchedStmtUnits += toMinorUnits(sl.creditAmount, 2) - toMinorUnits(sl.debitAmount, 2);
        }
      }

      // Adjusted Bank = statementEndingBalance + unmatchedBookUnits (deposits in transit - outstanding checks)
      // Adjusted Book = bookUnits + unmatchedStmtUnits (bank credits/fees not yet in book)
      const adjustedBank = stmtEndUnits + unmatchedBookUnits;
      const adjustedBook = bookUnits + unmatchedStmtUnits;
      const differenceUnits = adjustedBank - adjustedBook;

      if (differenceUnits !== BigInt(0)) {
        throw new ValidationError(
          `لا يمكن اعتماد التسوية لوجود فرق قدره (${fromMinorUnits(differenceUnits, 2)}) بين الرصيد البنكي المعدّل (${fromMinorUnits(adjustedBank, 2)}) والرصيد الدفتري المعدّل (${fromMinorUnits(adjustedBook, 2)}).`
        );
      }

      const existingRecon = await this.reconRepo.findCompletedForPeriod(companyId, bankAccountId, endDate, tx);
      if (existingRecon) {
        throw new ValidationError(
          `توجد تسوية معتمدة بالفعل لهذا الحساب البنكي بنفس تاريخ كشف الحساب (${endDate})؛ لا يمكن اعتماد تسوية ثانية لنفس الفترة.`
        );
      }

      // Segregation of duties: whoever matched the statement lines cannot approve the reconciliation
      // unless they hold the recorded higher authority (platform admin). Lines already settled by an earlier
      // reconciliation (reconciliationId set) are history, not part of this one.
      if (actorId && actorRole !== 'platform_admin') {
        const matchedByActor = statementLines.some(
          (line) => line.status === 'matched' && !line.reconciliationId && line.matchedBy === actorId
        );
        if (matchedByActor) {
          throw new ValidationError(
            'لا يمكن اعتماد التسوية من نفس المستخدم الذي قام بمطابقة سطورها؛ يلزم مستخدم آخر أو صلاحية أعلى معتمدة.'
          );
        }
      }

      const recon = await this.reconRepo.createCompletedReconciliation(
        companyId,
        {
          bankAccountId,
          statementEndDate: endDate,
          statementEndingBalance: fromMinorUnits(stmtEndUnits, 2),
          bookBalance: fromMinorUnits(bookUnits, 2),
          unmatchedStatementNet: fromMinorUnits(unmatchedStmtUnits, 2),
          unmatchedBookNet: fromMinorUnits(unmatchedBookUnits, 2),
          differenceAmount: '0.00',
          memo: input.memo?.trim() || null,
          actorId: actorId || null,
        },
        tx
      );

      const linkedCount = await this.reconRepo.linkMatchedLinesToReconciliation(
        companyId,
        bankAccountId,
        endDate,
        recon.id,
        tx
      );

      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'BANK_RECONCILIATION_COMPLETE',
          entityType: 'fin_bank_reconciliations',
          entityId: recon.id,
          metadata: {
            bankAccountId,
            statementEndDate: endDate,
            statementEndingBalance: recon.statementEndingBalance,
            bookBalance: recon.bookBalance,
            linkedLinesCount: linkedCount,
          },
        },
        { executor: tx }
      );

      return recon;
    });
  }
}

export const defaultBankReconcileService = new BankReconcileService();
