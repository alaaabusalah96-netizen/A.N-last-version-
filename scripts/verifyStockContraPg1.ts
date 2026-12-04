/**
 * AN-STOCK-CONTRA-PG-1: real PostgreSQL proof that the counter-account used by a stock movement is stored
 * in inv_stock_movements.contra_account_id (createMovement and createMovementsBulk). Runs the real services as the non-superuser app role (DATABASE_URL);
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
import { defaultStockRepository } from '../src/server/inventory/stockRepository.js';

const uuid = () => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  const appUrl = process.env.DATABASE_URL || '';
  if (!adminUrl || !appUrl) { blocked('AN-STOCK-CONTRA-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }

  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const who = await admin.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  const appRole = new pg.Client(buildPgConfig(appUrl, process.env));
  await appRole.connect();
  const app = await appRole.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  await appRole.end();
  await check('SCA-0 the code under test runs as a non-superuser without BYPASSRLS',
    app.rows[0].rolsuper === false && app.rows[0].rolbypassrls === false && app.rows[0].u !== who.rows[0]?.u, JSON.stringify(app.rows[0]));

  const tag = Date.now().toString(36);
  const A = uuid(); const actor = uuid();
  await admin.query(`INSERT INTO platform_users (id, username, password_hash, role) VALUES ($1, $2, 'x', 'user')`, [actor, `sca-${tag}`]);
  await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [A, `TEST-SCA-${tag}`]);
  await withTenantTransaction(A, async (tx) => {
    await seedCompanyAccountingDefaults(tx, A, actor);
    await seedCompanyAccountingPeriods(tx, A);
  });
  const postable = await admin.query(`SELECT id, account_type FROM accounts WHERE company_id = $1 AND is_postable AND is_active ORDER BY code`, [A]);
  const equityA = postable.rows.find((r: any) => r.account_type === 'equity').id as string;
  const whA = await defaultWarehouseRepository.create(A, { code: 'W1', nameAr: 'مخزن' });
  const itemA = await defaultItemRepository.create(A, { code: 'IT-1', nameAr: 'صنف' });
  const itemB = await defaultItemRepository.create(A, { code: 'IT-2', nameAr: 'صنف 2' });
  const prof = await valuation.createProfile(A, { name: 'PMA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true }, actor);
  await valuation.assignItemProfile(A, itemA.id, prof.id, actor);

  const contraOf = async (id: string) => (await admin.query(`SELECT contra_account_id AS c FROM inv_stock_movements WHERE id = $1`, [id])).rows[0].c as string | null;

  const rec = await defaultStockService.receiveStock(A, { warehouseId: whA.id, itemId: itemA.id, qty: 10, unitCost: 25, costSource: 'OPENING', reason: 'opening', expenseAccountId: equityA } as any, actor);
  await check('SCA-1 manual receipt stores the counter-account it credited', (await contraOf(rec.movement.id)) === equityA, String(await contraOf(rec.movement.id)));
  await check('SCA-2 the returned movement carries contraAccountId', (rec.movement as any).contraAccountId === equityA);

  const adj = await defaultStockService.adjustStock(A, { warehouseId: whA.id, itemId: itemA.id, adjustmentType: 'adjustment', direction: 'increase', qty: 2, unitCost: 25, costSource: 'OPENING', reason: 'count', expenseAccountId: equityA } as any, actor);
  await check('SCA-3 stock adjustment stores its counter-account', (await contraOf(adj.movement.id)) === equityA, String(await contraOf(adj.movement.id)));

  const noContra = await withTenantTransaction(A, (tx) => defaultStockRepository.createMovement(A, whA.id, itemA.id, 'receive', 1, 'no contra', actor, undefined, tx));
  await check('SCA-4 createMovement without a counter-account stores NULL', (await contraOf(noContra.id)) === null);
  const withContra = await withTenantTransaction(A, (tx) => defaultStockRepository.createMovement(A, whA.id, itemA.id, 'receive', 1, 'with contra', actor, undefined, tx, equityA));
  await check('SCA-5 createMovement with a counter-account stores it', (await contraOf(withContra.id)) === equityA);

  await withTenantTransaction(A, async (tx) => {
    await defaultStockRepository.createMovementsBulk(A, whA.id, [{ itemId: itemA.id, qty: 1 }, { itemId: itemB.id, qty: 2 }], 'receive', 'bulk-null', actor, tx);
    await defaultStockRepository.createMovementsBulk(A, whA.id, [{ itemId: itemA.id, qty: 3 }, { itemId: itemB.id, qty: 4 }], 'receive', 'bulk-contra', actor, tx, equityA);
  });
  const bulk = await admin.query(`SELECT memo, count(*)::int AS n, count(contra_account_id)::int AS withc FROM inv_stock_movements WHERE company_id = $1 AND memo IN ('bulk-null','bulk-contra') GROUP BY memo`, [A]);
  const bm = Object.fromEntries(bulk.rows.map((r: any) => [r.memo, r]));
  await check('SCA-6 createMovementsBulk without a counter-account stores NULL on every row', bm['bulk-null']?.n === 2 && bm['bulk-null']?.withc === 0, JSON.stringify(bm['bulk-null']));
  await check('SCA-7 createMovementsBulk with a counter-account stores it on every row', bm['bulk-contra']?.n === 2 && bm['bulk-contra']?.withc === 2, JSON.stringify(bm['bulk-contra']));

  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
