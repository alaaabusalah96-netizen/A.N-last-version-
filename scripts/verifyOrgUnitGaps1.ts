import 'dotenv/config';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
// } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultSalesDeliveryService } from '../src/server/sales/salesDeliveryService.js';
import { defaultSalesInvoiceService } from '../src/server/sales/salesInvoiceService.js';
import { defaultSalesCollectionService } from '../src/server/sales/salesCollectionService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultOrgUnitService } from '../src/server/org/orgUnitService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

// Org unit gaps: Arabic messages, move under another parent, no deactivation of a unit with active children, entries or warehouses.
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const adminId = (await new UserRepository().createUser({ username: `og_pa_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `OG_${sfx}`.slice(0, 20), nameAr: `شركة وحدات ${sfx}`, createdBy: adminId })).id;
  const svc = defaultOrgUnitService;
  const err = async (f: () => Promise<any>) => { try { await f(); return ''; } catch (e: any) { return String(e.message); } };
  const A = await svc.createUnit(cid, { code: 'A1', nameAr: 'الإدارة', unitType: 'division' } as any, adminId);
  const B = await svc.createUnit(cid, { code: 'B1', nameAr: 'فرع ب', unitType: 'branch', parentId: A.id } as any, adminId);
  const C = await svc.createUnit(cid, { code: 'C1', nameAr: 'قسم ج', unitType: 'department', parentId: B.id } as any, adminId);
  const D = await svc.createUnit(cid, { code: 'D1', nameAr: 'فرع د', unitType: 'branch' } as any, adminId);

  await check('G1: duplicate code gives an Arabic message', /بنفس الكود/.test(await err(() => svc.createUnit(cid, { code: 'A1', nameAr: 'x', unitType: 'branch' } as any, adminId))));
  await check('G2: missing name gives an Arabic message', /مطلوب/.test(await err(() => svc.createUnit(cid, { code: 'Z1', nameAr: '', unitType: 'branch' } as any, adminId))));
  await check('G3: a unit with an active child cannot be deactivated (Arabic)', /وحدة نشطة/.test(await err(() => svc.updateUnit(cid, B.id, { isActive: false }, adminId))));
  const mv = await svc.updateUnit(cid, B.id, { parentId: D.id }, adminId);
  const kids = (await svc.listUnits(cid)).find((u) => u.id === C.id)!;
  await check('G4: moving B under D rewrites the path of B and of its child C', mv.path === '/D1/B1/' && kids.path === '/D1/B1/C1/', `${mv.path} | ${kids.path}`);
  await check('G5: a unit cannot move under its own descendant', /وحداتها الفرعية/.test(await err(() => svc.updateUnit(cid, D.id, { parentId: C.id }, adminId))));
  await check('G6: a unit cannot be its own parent', /لنفسها/.test(await err(() => svc.updateUnit(cid, D.id, { parentId: D.id }, adminId))));
  const root = await svc.updateUnit(cid, B.id, { parentId: null }, adminId);
  const kids2 = (await svc.listUnits(cid)).find((u) => u.id === C.id)!;
  await check('G7: moving to the root works and the child path follows', root.path === '/B1/' && kids2.path === '/B1/C1/', `${root.path} | ${kids2.path}`);
  await svc.updateUnit(cid, C.id, { isActive: false }, adminId);
  const off = await svc.updateUnit(cid, A.id, { isActive: false }, adminId);
  await check('G8: a unit with no children, entries or warehouses can be deactivated', off.isActive === false);
  // Journal entry on D blocks deactivation.
  const admin = new pg.Client(buildPgConfig(process.env.MIGRATION_DATABASE_URL || dbUrl, process.env));
  await admin.connect();
  try {
    await admin.query(`INSERT INTO journal_entries (company_id, entry_no, entry_date, memo, status, org_unit_id) VALUES ($1, 'JE-OG1', CURRENT_DATE, 'x', 'draft', $2)`, [cid, D.id]);
  } catch (e: any) { console.log('seed JE failed', e.message); } finally { await admin.end(); }
  await check('G9: a unit with a journal entry cannot be deactivated (Arabic)', /قيد محاسبي/.test(await err(() => svc.updateUnit(cid, D.id, { isActive: false }, adminId))));

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
