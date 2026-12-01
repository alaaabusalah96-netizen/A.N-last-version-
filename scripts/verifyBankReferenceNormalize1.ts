import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultBankAccountService } from '../src/server/banking/bankAccountService.js';
import { defaultBankReconcileService } from '../src/server/banking/bankReconcileService.js';
import { normalizeBankReference, SQL_NORMALIZED_REFERENCE } from '../src/server/banking/bankReference.js';
import { ConflictError } from '../src/server/http/errors.js';

console.log('========================================================================');
console.log('=== VERIFY AN-BANK-REF-NORM-1: reference normalize + import locking  ===');
console.log('========================================================================');

function assertLoopbackUrl(raw: string, varName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${varName} is invalid URL format`);
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error(`${varName} host '${parsed.hostname}' is not loopback. Refusing destructive test run.`);
  }
  return parsed;
}

const line = (reference: string | null, debit = '100.00', credit = '0') => ({
  statementDate: '2026-01-15',
  valueDate: null,
  reference,
  description: 'سطر اختبار تطبيع المرجع',
  debitAmount: debit,
  creditAmount: credit,
});

async function expectConflict(promise: Promise<unknown>): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (err) {
    return err instanceof ConflictError;
  }
}

async function run() {
  const rootDir = process.cwd();

  // S0: Registration check
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  await check(
    'S0: verifyBankReferenceNormalize1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyBankReferenceNormalize1.ts') &&
      pkgJson?.scripts?.['test:bank-reference-normalize-1'] === 'tsx scripts/verifyBankReferenceNormalize1.ts'
  );

  // S1: static wiring of the fix
  const svcSrc = fs.readFileSync(path.join(rootDir, 'src/server/banking/bankReconcileService.ts'), 'utf8');
  await check(
    'S1: bankReconcileService stores the normalized reference and matches duplicates with the SQL normal form under the advisory lock',
    svcSrc.includes('reference: normalizeBankReference(line.reference)') &&
      svcSrc.includes('${SQL_NORMALIZED_REFERENCE(\'reference\')} = $4') &&
      svcSrc.includes('pg_advisory_xact_lock')
  );
  const csvSrc = fs.readFileSync(path.join(rootDir, 'src/lib/bankCsv.ts'), 'utf8');
  await check(
    'S2: bankCsv shares the one delimiter splitter and enforces line and byte caps',
    csvSrc.includes('splitCsvRowsDelimited') &&
      csvSrc.includes('MAX_BANK_IMPORT_LINES') &&
      csvSrc.includes('MAX_BANK_CSV_BYTES')
  );

  // S3: pure normalization unit behavior (no DB)
  await check(
    'S3: normalizeBankReference unifies case, whitespace, zero-width chars and Arabic-Indic digits; empty becomes null',
    normalizeBankReference(' tr-001 ') === 'TR-001' &&
      normalizeBankReference('TR-٠٠١') === 'TR-001' &&
      normalizeBankReference('TR-001\u200B') === 'TR-001' &&
      normalizeBankReference('TR\u00A0\u00A0001') === 'TR 001' &&
      normalizeBankReference('   ') === null &&
      normalizeBankReference(null) === null &&
      SQL_NORMALIZED_REFERENCE('reference').includes('translate')
  );

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live bank reference verification is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  try {
    assertLoopbackUrl(dbUrl, 'DATABASE_URL');
  } catch (err) {
    blocked(err instanceof Error ? err.message : String(err));
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const executor = await getDefaultExecutor();
  if (!executor) {
    blocked('Unable to connect to database executor. Live bank reference verification is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl || migrationUrl.trim() === '') {
    blocked('MIGRATION_DATABASE_URL is not set. Direct legacy-row setup is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const sql = new pg.Client(buildPgConfig(migrationUrl));
  await sql.connect();

  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let cleanupFailed = false;

  try {
    const companyRepo = new CompanyRepository();
    const userRepo = new UserRepository();
    const user = await userRepo.createUser({
      username: `bnk_usr_${unique}`,
      passwordHash: 'dummy_hash_bnk_1',
      role: 'platform_admin',
    });
    userIds.push(user.id);
    const comp = await companyRepo.create({
      code: `BNK-${unique}`.slice(0, 20),
      nameAr: `شركة اختبار تطبيع المرجع ${unique}`,
      createdBy: user.id,
    });
    companyIds.push(comp.id);
    const glAcc = await defaultAccountService.createAccount(
      comp.id,
      { code: `BGL-${unique}`.slice(0, 20), nameAr: 'حساب بنك اختبار', accountType: 'asset', isPostable: true },
      user.id
    );
    const bank = await defaultBankAccountService.createAccount(
      comp.id,
      { code: `BA-${unique}`.slice(0, 16), nameAr: 'بنك الاختبار', bankName: 'بنك مصر', glAccountId: glAcc.id },
      user.id
    );

    // L1: stored reference is the normal form
    const created = await defaultBankReconcileService.addStatementLines(comp.id, bank.id, [line(' tr-001 ')], user.id);
    await check('L1: a messy reference " tr-001 " is stored in its normal form "TR-001"', created[0]?.reference === 'TR-001');

    // L2: every variant of the same reference is refused as already imported
    const variants = ['TR-001', 'tr-001', ' TR-001  ', 'TR-001\u200B', 'TR-٠٠١'];
    let allConflict = true;
    for (const v of variants) {
      if (!(await expectConflict(defaultBankReconcileService.addStatementLines(comp.id, bank.id, [line(v)], user.id)))) {
        allConflict = false;
      }
    }
    await check('L2: case/space/zero-width/Arabic-digit variants of an imported reference are all refused as duplicates', allConflict);

    // L3: legacy unnormalized row is caught by the SQL normal form (control proves the old exact match was blind)
    const legacyInsert = await sql.query(
      `INSERT INTO fin_bank_statement_lines (company_id, bank_account_id, statement_date, reference, description, debit_amount, credit_amount, created_by)
       VALUES ($1, $2, '2026-01-16', '  legacy-7 ', 'صف قديم غير مطبع', 50.00, 0, $3) RETURNING id`,
      [comp.id, bank.id, user.id]
    );
    const legacyId = legacyInsert.rows[0]?.id;
    const oldBlind = await sql.query(
      `SELECT 1 FROM fin_bank_statement_lines WHERE company_id = $1 AND bank_account_id = $2 AND statement_date = '2026-01-16'::date
         AND reference = 'LEGACY-7' AND debit_amount = 50.00::numeric AND credit_amount = 0::numeric LIMIT 1`,
      [comp.id, bank.id]
    );
    const newSees = await sql.query(
      `SELECT 1 FROM fin_bank_statement_lines WHERE company_id = $1 AND bank_account_id = $2 AND statement_date = '2026-01-16'::date
         AND ${SQL_NORMALIZED_REFERENCE('reference')} = 'LEGACY-7' AND debit_amount = 50.00::numeric AND credit_amount = 0::numeric LIMIT 1`,
      [comp.id, bank.id]
    );
    const legacyConflict = await expectConflict(
      defaultBankReconcileService.addStatementLines(
        comp.id,
        bank.id,
        [{ ...line('LEGACY-7', '50.00', '0'), statementDate: '2026-01-16' }],
        user.id
      )
    );
    await check(
      'L3: legacy unnormalized row is invisible to the old exact match (control: 0 rows) but the normalized lookup sees it and refuses the re-import',
      Boolean(legacyId) && oldBlind.rows.length === 0 && newSees.rows.length === 1 && legacyConflict
    );

    // L4: concurrent imports of the same normalized reference -> exactly one succeeds
    const concurrentRefs = ['CC-9', 'cc-9', ' CC-9 ', 'CC-9\u200B', 'Cc-9', 'cC-9'];
    const results = await Promise.all(
      concurrentRefs.map((r) =>
        defaultBankReconcileService
          .addStatementLines(comp.id, bank.id, [{ ...line(r), statementDate: '2026-01-17' }], user.id)
          .then(() => 'ok')
          .catch((err) => (err instanceof ConflictError ? 'conflict' : `other:${String(err)}`))
      )
    );
    const okCount = results.filter((r) => r === 'ok').length;
    const conflictCount = results.filter((r) => r === 'conflict').length;
    const ccRows = await sql.query(
      `SELECT COUNT(*)::int AS n FROM fin_bank_statement_lines
        WHERE company_id = $1 AND bank_account_id = $2 AND statement_date = '2026-01-17'::date
          AND ${SQL_NORMALIZED_REFERENCE('reference')} = 'CC-9'`,
      [comp.id, bank.id]
    );
    await check(
      'L4: 6 concurrent imports of the same normalized reference: exactly 1 succeeds, 5 get ConflictError, exactly 1 row stored',
      okCount === 1 && conflictCount === 5 && ccRows.rows[0]?.n === 1
    );

    // L5: in-batch duplicate with different raw forms of one reference is refused
    const batchConflict = await expectConflict(
      defaultBankReconcileService.addStatementLines(
        comp.id,
        bank.id,
        [{ ...line('DUP-1'), statementDate: '2026-01-18' }, { ...line('dup-1 '), statementDate: '2026-01-18' }],
        user.id
      )
    );
    const dupRows = await sql.query(
      `SELECT COUNT(*)::int AS n FROM fin_bank_statement_lines
        WHERE company_id = $1 AND bank_account_id = $2 AND statement_date = '2026-01-18'::date`,
      [comp.id, bank.id]
    );
    await check(
      'L5: one batch containing "DUP-1" and "dup-1 " is refused as an in-batch duplicate and nothing is inserted',
      batchConflict && dupRows.rows[0]?.n === 0
    );
  } finally {
    try { await sql.end(); } catch {}
    const cleanupUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    if (cleanupUrl && companyIds.length > 0) {
      const client = new pg.Client(buildPgConfig(cleanupUrl));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('DELETE FROM fin_bank_statement_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM fin_bank_reconciliations WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM fin_bank_accounts WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounts WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM company_settings WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounting_sequences WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM audit_logs WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM companies WHERE id = ANY($1::uuid[])', [companyIds]);
        if (userIds.length > 0) {
          await client.query('DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM platform_users WHERE id = ANY($1::uuid[])', [userIds]);
        }
        await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try {
          await client.query('ROLLBACK');
        } catch {}
        console.error('[cleanup] Failed cleaning up verifyBankReferenceNormalize1:', cleanupErr);
      } finally {
        await client.end();
      }
    }
    await closeAllExecutors();
  }

  const { exitCode } = summary();
  if (cleanupFailed) {
    process.exit(1);
  }
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyBankReferenceNormalize1] Fatal error:', err);
  process.exit(1);
});
