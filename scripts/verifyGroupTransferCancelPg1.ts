/**
 * AN-GT-CANCEL-PG-1: real PostgreSQL proof that cancelling a shipped group transfer reverses the
 * ship journal exactly once. Runs the real services as the non-superuser app role (DATABASE_URL);
 * only fixture rows that no service creates (companies, group, users) are inserted with the
 * migration role (MIGRATION_DATABASE_URL).
 */
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { seedCompanyAccountingDefaults } from '../src/server/org/companyAccountingDefaults.js';
import { seedCompanyAccountingPeriods } from '../src/server/org/companyAccountingPeriods.js';
import { defaultItemRepository } from '../src/server/inventory/itemRepository.js';
import { defaultWarehouseRepository } from '../src/server/inventory/warehouseRepository.js';
import { defaultStockService } from '../src/server/inventory/stockService.js';
import { defaultInventoryValuationService as valuation } from '../src/server/inventory/inventoryValuationService.js';
import { defaultGroupTransferService as svc } from '../src/server/inventory/groupTransferService.js';

const uuid = () => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  const appUrl = process.env.DATABASE_URL || '';
  if (!adminUrl || !appUrl) { blocked('AN-GT-CANCEL-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }

  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const who = await admin.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  const appRole = new pg.Client(buildPgConfig(appUrl, process.env));
  await appRole.connect();
  const app = await appRole.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  await appRole.end();
  await check('CGT-0 the code under test runs as a non-superuser without BYPASSRLS',
    app.rows[0].rolsuper === false && app.rows[0].rolbypassrls === false && app.rows[0].u !== who.rows[0]?.u, JSON.stringify(app.rows[0]));

  const tag = Date.now().toString(36);
  const A = uuid(); const B = uuid(); const actor = uuid(); const group = uuid();
  await admin.query(`INSERT INTO platform_users (id, username, password_hash, role) VALUES ($1, $2, 'x', 'user')`, [actor, `gtc-${tag}`]);
  for (const [id, code] of [[A, `TEST-GTA-${tag}`], [B, `TEST-GTB-${tag}`]]) {
    await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [id, code]);
  }
  await admin.query(`INSERT INTO company_groups (id, code, name_ar, created_by) VALUES ($1, $2, $2, $3)`, [group, `TEST-GRP-${tag}`, actor]);
  for (const c of [A, B]) await admin.query(`INSERT INTO company_group_members (group_id, company_id) VALUES ($1, $2)`, [group, c]);

  // Chart, roles and periods via the real seeding code, as the app role.
  const accounts: Record<string, Record<string, string>> = {};
  for (const c of [A, B]) {
    await withTenantTransaction(c, async (tx) => {
      const r = await seedCompanyAccountingDefaults(tx, c, actor);
      await seedCompanyAccountingPeriods(tx, c);
      accounts[c] = Object.fromEntries(r.accounts.map((a) => [a.code, a.id]));
    });
  }
  const recvA = '';
  const payB = (await admin.query(`SELECT id FROM accounts WHERE company_id = $1 AND is_postable AND is_active AND account_type = 'liability' ORDER BY code LIMIT 1`, [B])).rows[0].id as string;
  const postable = await admin.query(`SELECT id, account_type, code FROM accounts WHERE company_id = $1 AND is_postable AND is_active ORDER BY code`, [A]);
  const assetsA = postable.rows.filter((r: any) => r.account_type === 'asset');
  const equityA = postable.rows.find((r: any) => r.account_type === 'equity');
  const settingsA = await admin.query(`SELECT inventory_account_id FROM company_settings WHERE company_id = $1`, [A]);
  const invA = settingsA.rows[0]?.inventory_account_id as string | undefined;
  const recvAcc = uuid();
  await withTenantTransaction(A, async (tx) => {
    await tx.query(`INSERT INTO accounts (id, company_id, code, name_ar, account_type, is_active, is_postable) VALUES ($1, $2, '1290', 'ذمم شركات المجموعة', 'asset', true, true)`, [recvAcc, A]);
  });
  await svc.setAccounts(A, { receivableAccountId: recvAcc, payableAccountId: null }, actor);
  await svc.setAccounts(B, { receivableAccountId: null, payableAccountId: payB }, actor);

  const whA = await defaultWarehouseRepository.create(A, { code: 'W1', nameAr: 'مخزن أ' });
  const whB = await defaultWarehouseRepository.create(B, { code: 'W1', nameAr: 'مخزن ب' });
  const itemA = await defaultItemRepository.create(A, { code: 'IT-1', nameAr: 'صنف' });
  const itemB = await defaultItemRepository.create(B, { code: 'IT-1', nameAr: 'صنف' });
  for (const [c, it] of [[A, itemA.id], [B, itemB.id]] as const) {
    const prof = await valuation.createProfile(c, { name: 'PMA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true }, actor);
    await valuation.assignItemProfile(c, it, prof.id, actor);
  }
  await defaultStockService.receiveStock(A, { warehouseId: whA.id, itemId: itemA.id, qty: 10, unitCost: 25, costSource: 'OPENING', reason: 'opening', expenseAccountId: equityA?.id } as any, actor);

  const totals = async () => {
    const r = await admin.query(
      `SELECT a.code, COALESCE(sum(l.debit),0)::float8 AS dr, COALESCE(sum(l.credit),0)::float8 AS cr
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
        WHERE l.company_id = $1 AND e.status = 'posted' GROUP BY a.code ORDER BY a.code`, [A]);
    return Object.fromEntries(r.rows.map((x: any) => [x.code, { dr: x.dr, cr: x.cr, net: Math.round((x.dr - x.cr) * 10000) / 10000 }]));
  };
  const qty = async () => Number((await admin.query(`SELECT COALESCE(sum(qty),0)::float8 AS q FROM inv_stock_balances WHERE company_id = $1 AND item_id = $2`, [A, itemA.id])).rows[0].q);

  const before = await totals(); const qBefore = await qty();
  const shipped = await svc.ship(A, { toCompanyId: B, fromWarehouseId: whA.id, reference: `GT-${tag}`, lines: [{ itemId: itemA.id, qty: 4 }] }, actor);
  const afterShip = await totals(); const qShip = await qty();
  await check('CGT-1 ship moved 4 units out and posted a balanced journal', qShip === qBefore - 4 && JSON.stringify(afterShip) !== JSON.stringify(before), JSON.stringify({ qBefore, qShip }));

  await svc.cancel(A, shipped.id, 'test cancel', actor);
  const afterCancel = await totals(); const qCancel = await qty();
  const codes = new Set([...Object.keys(before), ...Object.keys(afterCancel)]);
  const drift = [...codes].filter((c) => (afterCancel[c]?.net ?? 0) !== (before[c]?.net ?? 0));
  await check('CGT-2 stock quantity is restored once after cancel', qCancel === qBefore, JSON.stringify({ qBefore, qCancel }));
  await check('CGT-3 net ledger balance per account after cancel equals the balance before the ship (journal reversed exactly once)', drift.length === 0,
    JSON.stringify(drift.map((c) => ({ code: c, before: before[c]?.net ?? 0, after: afterCancel[c]?.net ?? 0 }))));
  const sumDr = Object.values(afterCancel).reduce((s: number, v: any) => s + v.dr, 0);
  const sumCr = Object.values(afterCancel).reduce((s: number, v: any) => s + v.cr, 0);
  await check('CGT-4 total debit equals total credit after cancel', Math.abs(sumDr - sumCr) < 0.0001, JSON.stringify({ sumDr, sumCr }));

  let second = '';
  try { await svc.cancel(A, shipped.id, 'again', actor); second = 'NO_ERROR'; } catch (e: any) { second = e?.message || String(e); }
  const afterSecond = await totals();
  await check('CGT-5 a second cancel is rejected and posts nothing', second !== 'NO_ERROR' && JSON.stringify(afterSecond) === JSON.stringify(afterCancel) && (await qty()) === qBefore, second);

  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
