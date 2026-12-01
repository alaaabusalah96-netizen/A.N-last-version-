import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultOrgUnitService } from '../src/server/org/orgUnitService.js';
import { defaultJournalService } from '../src/server/accounting/journalService.js';
import { defaultTrialBalanceService } from '../src/server/accounting/trialBalanceService.js';

console.log('=== VERIFY AN-TB-UNASSIGNED-1: branch trial balance reconciles to the company with an unassigned line ===');

async function run() {
  const rootDir = process.cwd();
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  await check(
    'S0: verifyTbUnassigned1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyTbUnassigned1.ts') && pkgJson?.scripts?.['test:tb-unassigned-1'] === 'tsx scripts/verifyTbUnassigned1.ts'
  );
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback.');
    process.exit(summary().exitCode);
  }
  const ex = await getDefaultExecutor();
  if (!ex) {
    blocked('no executor');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const adminId = (await new UserRepository().createUser({ username: `tbu_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `TBU_${sfx}`.slice(0, 20), nameAr: `شركة تقرير الوحدات ${sfx}`, createdBy: adminId })).id;
  let cleanupFailed = false;
  try {
    const cash = (await defaultAccountService.createAccount(cid, { code: '1010', nameAr: 'الصندوق', accountType: 'asset', isPostable: true }, adminId)).id;
    const cap = (await defaultAccountService.createAccount(cid, { code: '3010', nameAr: 'رأس المال', accountType: 'equity', isPostable: true }, adminId)).id;
    const year = new Date().toISOString().slice(0, 4);
    await defaultPeriodService.createPeriod(cid, { code: `FY-${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` }, adminId);
    const u1 = await defaultOrgUnitService.createUnit(cid, { code: 'BR-1', nameAr: 'فرع 1', unitType: 'branch' } as any, adminId);
    const u2 = await defaultOrgUnitService.createUnit(cid, { code: 'BR-2', nameAr: 'فرع 2', unitType: 'branch' } as any, adminId);
    const date = `${year}-01-15`;
    const post = async (amount: number, orgUnitId?: string) => {
      const d = await defaultJournalService.createDraftEntry(
        cid,
        { entryDate: date, memo: 'قيد اختبار', orgUnitId, lines: [{ accountId: cash, debit: amount, credit: 0 }, { accountId: cap, debit: 0, credit: amount }] } as any,
        adminId,
        true
      );
      await defaultJournalService.postEntry(cid, d.id, adminId, true);
    };
    await post(1000, u1.id);
    await post(300, u2.id);
    await post(700); // legacy-style entry with no organizational unit
    await post(50);

    const rec = await defaultTrialBalanceService.getUnitReconciliation(cid, {}, adminId, true);
    await check(
      'U1: company total 2050, units 1000 and 300, unassigned 750; units + unassigned reconcile to the company total (difference 0)',
      rec.company.totalDebit === 2050 &&
        rec.company.totalCredit === 2050 &&
        rec.units.length === 2 &&
        rec.unassigned.totalDebit === 750 &&
        rec.unassigned.totalCredit === 750 &&
        rec.differenceDebit === 0 &&
        rec.differenceCredit === 0 &&
        rec.reconciled === true,
      JSON.stringify({ c: rec.company, u: rec.units.map((x) => x.totalDebit), un: rec.unassigned.totalDebit })
    );
    const tbU = await defaultTrialBalanceService.getTrialBalance(cid, { orgUnitId: 'unassigned' }, adminId, true);
    await check(
      'U2: trial balance for the unassigned line equals 750 / 750, is balanced, and is named غير مخصص لوحدة',
      tbU.grandTotalDebit === 750 && tbU.grandTotalCredit === 750 && tbU.isBalanced && tbU.orgUnitNameAr === 'غير مخصص لوحدة'
    );
    const tb1 = await defaultTrialBalanceService.getTrialBalance(cid, { orgUnitId: u1.id }, adminId, true);
    await check('U3: a real unit trial balance is unchanged (1000 / 1000)', tb1.grandTotalDebit === 1000 && tb1.grandTotalCredit === 1000);
    const all = await defaultTrialBalanceService.getTrialBalance(cid, {}, adminId, true);
    await check('U4: the company trial balance is 2050 / 2050', all.grandTotalDebit === 2050 && all.grandTotalCredit === 2050);
    await check(
      'U5: unit trial balances 1000 + 300 plus unassigned 750 equal the company 2050 (what the branch tester saw missing)',
      tb1.grandTotalDebit + (await defaultTrialBalanceService.getTrialBalance(cid, { orgUnitId: u2.id }, adminId, true)).grandTotalDebit + tbU.grandTotalDebit === all.grandTotalDebit
    );
  } finally {
    const cleanupUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    const client = new pg.Client(buildPgConfig(cleanupUrl));
    try {
      await client.connect();
      await client.query('BEGIN');
      await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
      await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
      await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');
      for (const t of ['journal_lines', 'journal_entries', 'org_units', 'company_settings', 'accounting_periods', 'accounting_sequences', 'accounts', 'audit_logs']) {
        await client.query(`DELETE FROM ${t} WHERE company_id = $1`, [cid]);
      }
      await client.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [adminId]);
      await client.query('DELETE FROM platform_users WHERE id = $1', [adminId]);
      await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
      await client.query('ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability');
      await client.query('ALTER TABLE journal_lines ENABLE TRIGGER trg_journal_lines_immutability');
      await client.query('COMMIT');
    } catch (err) {
      cleanupFailed = true;
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[cleanup] failed:', err);
    } finally {
      await client.end();
    }
    await closeAllExecutors();
  }
  const { exitCode } = summary();
  process.exit(cleanupFailed ? 1 : exitCode);
}
run().catch((e) => {
  console.error('[verifyTbUnassigned1] Fatal error:', e);
  process.exit(1);
});
