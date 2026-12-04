import { Server } from 'http';
// Re-run marker: identical logic, comment only (CI rerun of the same battery after run #421 failed at the battery step).
import pg from 'pg';
import { check, blocked, summary, CookieJarFetch, loginAs, resetLoopbackRateLimits, addTestMembership } from './lib/testkit.js';
import { createApp } from '../src/server/app.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { defaultMembershipStore } from '../src/server/org/membershipStore.js';
import { AccountService } from '../src/server/accounting/accountService.js';
import { PeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsService } from '../src/server/org/companySettingsService.js';
import { resolveCompanyToday } from '../src/server/lib/calendarDate.js';

console.log('=========================================================================');
console.log('=== VERIFYING INVOICE ADJUSTMENT NOTES OVER HTTP (N1..N9)             ===');
console.log('=========================================================================');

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

async function isHttpAppReachable(baseUrl: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || '';
    return ct.includes('application/json');
  } catch {
    return false;
  }
}

async function run() {
  let baseUrl = (process.env.VERIFY_APP_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const dbUrl = process.env.DATABASE_URL;

  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. HTTP checks N1..N9 are BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  try {
    assertLoopbackUrl(dbUrl, 'DATABASE_URL');
    if (process.env.MIGRATION_DATABASE_URL && process.env.MIGRATION_DATABASE_URL.trim() !== '') {
      assertLoopbackUrl(process.env.MIGRATION_DATABASE_URL, 'MIGRATION_DATABASE_URL');
    }
  } catch (err) {
    blocked(err instanceof Error ? err.message : String(err));
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  const executor = await getDefaultExecutor();
  if (!executor) {
    blocked('Unable to connect to database executor. HTTP checks N1..N9 are BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  let localServer: Server | undefined;
  const prevCorsOrigins = process.env.CORS_ORIGINS;
  const reachable = await isHttpAppReachable(baseUrl);
  if (!reachable) {
    console.log(`[verifyAdjustmentNotesHttp1] External app not reachable at ${baseUrl}; starting ephemeral in-process server...`);
    const app = createApp();
    await new Promise<void>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => {
        const addr = s.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        process.env.CORS_ORIGINS = [prevCorsOrigins, baseUrl].filter(Boolean).join(',');
        resolve();
      });
      localServer = s;
    });
  }

  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let cleanupFailed = false;

  try {
    const companyRepo = new CompanyRepository();
    const userRepo = new UserRepository();
    const accountService = new AccountService();
    const periodService = new PeriodService();

    const commonPass = 'AdjNotePass123!';
    const passwordHash = await hashPassword(commonPass);

    const adminUser = await userRepo.createUser({
      username: `adj_http_adm_${unique}`,
      passwordHash,
      role: 'user',
    });
    userIds.push(adminUser.id);

    const comp = await companyRepo.create({
      code: `ADJH-${unique}`.slice(0, 20),
      nameAr: `شركة اختبار إشعارات ${unique}`,
      createdBy: adminUser.id,
    });
    companyIds.push(comp.id);
    await addTestMembership(defaultMembershipStore, adminUser.id, comp.id, 'company_admin', true);

    // The seeded chart of accounts already carries every account this test needs.
    const { accounts } = await accountService.seedDefaultCoa(comp.id);
    const ar = accounts.find((a) => a.code === '1200')!;
    const vatOut = accounts.find((a) => a.code === '2200')!;
    const vatIn = accounts.find((a) => a.code === '1500')!;
    const inventory = accounts.find((a) => a.code === '1400')!;
    const ap = accounts.find((a) => a.code === '2100')!;
    const salesReturns = accounts.find((a) => a.code === '4200')!;

    // The business date is the company's calendar day (Africa/Cairo by default), never the runner's
    // UTC date: between 00:00 and 02:00 Cairo the two are different days, and the date the voucher is
    // posted with must fall inside the period opened below. Both come from the same business date.
    const todayStr = await resolveCompanyToday(comp.id);
    const year = Number(todayStr.slice(0, 4));
    const month = todayStr.slice(5, 7);
    const lastDay = new Date(Date.UTC(year, Number(month), 0)).getUTCDate();

    await periodService.createPeriod(
      comp.id,
      {
        code: `${year}-${month}`,
        startDate: `${year}-${month}-01`,
        endDate: `${year}-${month}-${String(lastDay).padStart(2, '0')}`,
      },
      adminUser.id
    );

    await defaultCompanySettingsService.upsertSettings(adminUser.id, comp.id, {
      vatPayableAccountId: vatOut.id,
      vatInputAccountId: vatIn.id,
      inventoryAccountId: inventory.id,
      accountsPayableAccountId: ap.id,
      salesReturnsAccountId: salesReturns.id,
    });

    // Seed a posted sales invoice and a draft one directly: the note only needs the invoice header.
    const seedClient = new pg.Client(buildPgConfig(dbUrl));
    await seedClient.connect();
    await seedClient.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [comp.id]);
    const customerId = (
      await seedClient.query(
        `INSERT INTO sales_customers (company_id, code, name_ar) VALUES ($1, 'C-ADJ', 'عميل إشعارات') RETURNING id`,
        [comp.id]
      )
    ).rows[0].id;
    const postedInvoiceId = (
      await seedClient.query(
        `INSERT INTO sales_invoices (company_id, customer_id, invoice_no, invoice_date, status, subtotal, tax_amount, total_amount)
         VALUES ($1, $2, 'SINV-ADJ-1', $3, 'posted', 1000.00, 140.00, 1140.00) RETURNING id`,
        [comp.id, customerId, todayStr]
      )
    ).rows[0].id;
    const draftInvoiceId = (
      await seedClient.query(
        `INSERT INTO sales_invoices (company_id, customer_id, invoice_no, invoice_date, status, subtotal, tax_amount, total_amount)
         VALUES ($1, $2, 'SINV-ADJ-D', $3, 'draft', 500.00, 0.00, 500.00) RETURNING id`,
        [comp.id, customerId, todayStr]
      )
    ).rows[0].id;
    await seedClient.end();

    await resetLoopbackRateLimits(executor, [`user:${adminUser.username.toLowerCase()}`]);
    const jar = new CookieJarFetch();
    const { csrfToken } = await loginAs(jar, baseUrl, adminUser.username, commonPass);
    const jsonHeaders = { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken, Origin: baseUrl };

    // N1: empty list
    const resN1 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes?companyId=${comp.id}`);
    const bodyN1 = await resN1.json().catch(() => ({}));
    await check(
      `N1: GET /api/sales/adjustment-notes returns 200 with an empty list (got ${resN1.status})`,
      resN1.status === 200 && Array.isArray(bodyN1.notes) && bodyN1.notes.length === 0
    );

    // N2: create a decrease note (إشعار خصم) as a draft
    const resN2 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        companyId: comp.id,
        direction: 'decrease',
        invoiceId: postedInvoiceId,
        netAmount: 100,
        taxAmount: 14,
        reason: 'خصم إضافي متفق عليه بعد الفاتورة',
        noteDate: todayStr,
      }),
    });
    const bodyN2 = await resN2.json().catch(() => ({}));
    const noteId = bodyN2?.note?.id;
    await check(
      `N2: POST a decrease note returns 201 with a draft of 114.00 (got ${resN2.status}, total ${bodyN2?.note?.totalAmount})`,
      resN2.status === 201 && bodyN2?.note?.status === 'draft' && bodyN2?.note?.totalAmount === '114.00' && !!noteId
    );

    // N3: post it
    const resN3 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes/${noteId}/post`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ companyId: comp.id }),
    });
    const bodyN3 = await resN3.json().catch(() => ({}));
    const noteNo = bodyN3?.note?.noteNo;
    await check(
      `N3: posting the note returns 200, an ADJN number and a journal entry (got ${resN3.status}, no ${noteNo})`,
      resN3.status === 200 &&
        bodyN3?.note?.status === 'posted' &&
        typeof noteNo === 'string' &&
        noteNo.startsWith('ADJN') &&
        !!bodyN3?.note?.journalEntryId
    );

    // N4: the journal entry is balanced and lands on AR / sales returns / output VAT
    const jeId = bodyN3?.note?.journalEntryId;
    const checkClient = new pg.Client(buildPgConfig(dbUrl));
    await checkClient.connect();
    await checkClient.query(`SELECT set_config('app.current_tenant_id', $1, false)`, [comp.id]);
    const linesRes = await checkClient.query(
      `SELECT account_id, debit::text, credit::text FROM journal_lines WHERE company_id = $1 AND entry_id = $2`,
      [comp.id, jeId]
    );
    const debitSum = linesRes.rows.reduce((s: number, r: any) => s + Number(r.debit), 0);
    const creditSum = linesRes.rows.reduce((s: number, r: any) => s + Number(r.credit), 0);
    const lineFor = (accountId: string) => linesRes.rows.find((r: any) => r.account_id === accountId);
    const arLine = lineFor(ar.id);
    const retLine = lineFor(salesReturns.id);
    const vatLine = lineFor(vatOut.id);
    await check(
      `N4: journal entry is balanced at 114.00 and hits AR credit / sales-returns debit / output-VAT debit (debit ${debitSum}, credit ${creditSum})`,
      Math.round(debitSum * 100) === 11400 &&
        Math.round(creditSum * 100) === 11400 &&
        Number(arLine?.credit) === 114 &&
        Number(retLine?.debit) === 100 &&
        Number(vatLine?.debit) === 14
    );

    // N5: a second decrease that would exceed what is left of the invoice is refused in Arabic
    const resN5 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        companyId: comp.id,
        direction: 'decrease',
        invoiceId: postedInvoiceId,
        netAmount: 950,
        taxAmount: 133,
        reason: 'محاولة تجاوز قيمة الفاتورة',
        noteDate: todayStr,
      }),
    });
    const bodyN5 = await resN5.json().catch(() => ({}));
    const msgN5 = String(bodyN5?.error || bodyN5?.message || '');
    await check(
      `N5: a decrease beyond the invoice's remaining value returns 400 with an Arabic message (got ${resN5.status})`,
      resN5.status === 400 && /تتجاوز/.test(msgN5)
    );

    // N6: a posted note cannot be deleted (correction is an opposite note)
    const resN6 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes/${noteId}?companyId=${comp.id}`, {
      method: 'DELETE',
      headers: { 'x-csrf-token': csrfToken, Origin: baseUrl },
    });
    const stillThere = await checkClient.query(
      `SELECT status FROM adjustment_notes WHERE company_id = $1 AND id = $2`,
      [comp.id, noteId]
    );
    await check(
      `N6: deleting a posted note is refused and the note stays posted (got ${resN6.status}, status ${stillThere.rows[0]?.status})`,
      resN6.status >= 400 && stillThere.rows[0]?.status === 'posted'
    );

    // N7: a note on a draft invoice is refused
    const resN7 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        companyId: comp.id,
        direction: 'increase',
        invoiceId: draftInvoiceId,
        netAmount: 50,
        taxAmount: 0,
        reason: 'زيادة على فاتورة مسودة',
        noteDate: todayStr,
      }),
    });
    const bodyN7 = await resN7.json().catch(() => ({}));
    await check(
      `N7: a note on a non-posted invoice returns 400 with an Arabic message (got ${resN7.status})`,
      resN7.status === 400 && /غير مرحلة/.test(String(bodyN7?.error || bodyN7?.message || ''))
    );

    // N8: a note dated before its invoice is refused
    const resN8 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        companyId: comp.id,
        direction: 'increase',
        invoiceId: postedInvoiceId,
        netAmount: 50,
        taxAmount: 7,
        reason: 'إشعار بتاريخ قديم',
        noteDate: '2020-01-01',
      }),
    });
    const bodyN8 = await resN8.json().catch(() => ({}));
    await check(
      `N8: a note dated before the invoice returns 400 with an Arabic message (got ${resN8.status})`,
      resN8.status === 400 && /يسبق تاريخ الفاتورة/.test(String(bodyN8?.error || bodyN8?.message || ''))
    );

    // N9: the list now shows exactly the posted note with its number
    const resN9 = await jar.fetch(`${baseUrl}/api/sales/adjustment-notes?companyId=${comp.id}`);
    const bodyN9 = await resN9.json().catch(() => ({}));
    await check(
      `N9: GET list shows one posted note carrying ${noteNo}`,
      resN9.status === 200 && bodyN9.notes?.length === 1 && bodyN9.notes[0]?.noteNo === noteNo
    );
    await checkClient.end();
  } catch (err) {
    await check('Adjustment notes HTTP verification unexpected error', false, err instanceof Error ? err.message : String(err));
  } finally {
    const cleanupUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    if (cleanupUrl && companyIds.length > 0) {
      // The cleanup deletes audit rows and posted journal lines, so it has to lift four immutability
      // triggers first. Every one of them is restored to the state it had BEFORE this run, and the
      // run fails if even one of them is left disabled: a trigger silently switched off here would
      // remove the rule from the database for every later test and for production traffic.
      const immutabilityTriggers: Array<{ table: string; trigger: string }> = [
        { table: 'audit_logs', trigger: 'audit_logs_immutable' },
        { table: 'journal_entries', trigger: 'trg_journal_entries_immutability' },
        { table: 'journal_lines', trigger: 'trg_journal_lines_immutability' },
        { table: 'adjustment_notes', trigger: 'trg_adjustment_notes_posted_guard' },
      ];
      const readTriggerState = async (client: pg.Client): Promise<Map<string, string>> => {
        const states = new Map<string, string>();
        for (const t of immutabilityTriggers) {
          const r = await client.query<{ tgenabled: string }>(
            `SELECT t.tgenabled
               FROM pg_trigger t
               JOIN pg_class c ON c.oid = t.tgrelid
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relname = $1 AND t.tgname = $2 AND NOT t.tgisinternal`,
            [t.table, t.trigger]
          );
          states.set(`${t.table}.${t.trigger}`, r.rows[0]?.tgenabled ?? 'missing');
        }
        return states;
      };
      const restoreTrigger = async (client: pg.Client, table: string, trigger: string, state: string) => {
        if (state === 'D') return; // it was already disabled before this run: leave it exactly as found
        const mode = state === 'A' ? 'ENABLE ALWAYS' : state === 'R' ? 'ENABLE REPLICA' : 'ENABLE';
        await client.query(`ALTER TABLE ${table} ${mode} TRIGGER ${trigger}`);
      };
      const client = new pg.Client(buildPgConfig(cleanupUrl));
      try {
        await client.connect();
        const originalTriggerState = await readTriggerState(client);
        await client.query('BEGIN');
        for (const t of immutabilityTriggers) {
          if (originalTriggerState.get(`${t.table}.${t.trigger}`) === 'missing') continue;
          await client.query(`ALTER TABLE ${t.table} DISABLE TRIGGER ${t.trigger}`);
        }

        await client.query('DELETE FROM adjustment_notes WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM journal_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query(
          'UPDATE journal_entries SET reversed_by_entry_id = NULL WHERE company_id = ANY($1::uuid[])',
          [companyIds]
        );
        await client.query('DELETE FROM journal_entries WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoices WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_customers WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM company_settings WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounting_periods WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounting_sequences WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounts WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM company_memberships WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM audit_logs WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM companies WHERE id = ANY($1::uuid[])', [companyIds]);
        if (userIds.length > 0) {
          await client.query('DELETE FROM user_sessions WHERE user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM platform_users WHERE id = ANY($1::uuid[])', [userIds]);
        }
        // Restore ALL four triggers that the purge disabled, each to the state it had before the run.
        for (const t of immutabilityTriggers) {
          await restoreTrigger(client, t.table, t.trigger, originalTriggerState.get(`${t.table}.${t.trigger}`) ?? 'O');
        }
        await client.query('COMMIT');
        // Prove it instead of trusting the ENABLE statements: read the catalog back and fail the run
        // if any trigger that was enabled before is still disabled.
        const afterTriggerState = await readTriggerState(client);
        const stillDisabled = immutabilityTriggers
          .map((t) => `${t.table}.${t.trigger}`)
          .filter((key) => {
            const before = originalTriggerState.get(key) ?? 'missing';
            const after = afterTriggerState.get(key) ?? 'missing';
            if (before === 'missing') return after !== 'missing';
            if (before === 'D') return after !== 'D';
            return after !== before;
          });
        const restoredAllTriggers = stillDisabled.length === 0;
        if (!restoredAllTriggers) cleanupFailed = true;
        await check(
          `cleanup restores all four immutability triggers to their original state${
            restoredAllTriggers ? '' : ` — still wrong: ${stillDisabled.join(', ')}`
          }`,
          restoredAllTriggers
        );
        console.log('[cleanup] adjustment-note HTTP test data purged cleanly.');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try {
          await client.query('ROLLBACK');
        } catch {
          /* ignore */
        }
        console.error('[cleanup] Failed cleaning up verifyAdjustmentNotesHttp1:', cleanupErr);
      } finally {
        await client.end();
      }
    }
    if (localServer) localServer.close();
    if (prevCorsOrigins === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = prevCorsOrigins;
    await closeAllExecutors();
  }

  const { exitCode } = summary();
  if (cleanupFailed) {
    console.error('[cleanup] Cleanup failed. Failing test to prevent silent leakage.');
    process.exit(1);
  }
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyAdjustmentNotesHttp1] Fatal error:', err);
  process.exit(1);
});
