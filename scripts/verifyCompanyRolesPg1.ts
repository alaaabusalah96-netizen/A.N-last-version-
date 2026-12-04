/**
 * AN-COMPANY-ROLES-PG-1: real PostgreSQL proof that company account roles (including receivable and sales revenue) can be saved, are read back,
 * and every role refuses an account of another company, a wrong type, an inactive account or a header account;
 * the default fixed-asset accounts are accepted by a fixed-asset class. Runs the real services as the non-superuser app role (DATABASE_URL);
 * only fixture rows that no service creates (companies, group, users) are inserted with the
 * migration role (MIGRATION_DATABASE_URL).
 */
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { usableAccounts } from '../src/lib/accountRules.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { defaultCompanySettingsService as settings } from '../src/server/org/companySettingsService.js';
import { defaultFixedAssetService as fixedAssets } from '../src/server/assets/fixedAssetService.js';
import { defaultRoleService } from '../src/server/rbac/roleService.js';
import { PERMISSIONS } from '../src/server/rbac/permissions.js';
import { ROLE_PERMISSIONS } from '../src/server/rbac/roles.js';
import { seedCompanyAccountingDefaults } from '../src/server/org/companyAccountingDefaults.js';
import { seedCompanyAccountingPeriods } from '../src/server/org/companyAccountingPeriods.js';

const uuid = () => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  const appUrl = process.env.DATABASE_URL || '';
  if (!adminUrl || !appUrl) { blocked('AN-COMPANY-ROLES-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }

  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const who = await admin.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  const appRole = new pg.Client(buildPgConfig(appUrl, process.env));
  await appRole.connect();
  const app = await appRole.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  await appRole.end();
  await check('CRL-0 the code under test runs as a non-superuser without BYPASSRLS',
    app.rows[0].rolsuper === false && app.rows[0].rolbypassrls === false && app.rows[0].u !== who.rows[0]?.u, JSON.stringify(app.rows[0]));

  const tag = Date.now().toString(36);
  const A = uuid(); const B = uuid(); const actor = uuid();
  await admin.query(`INSERT INTO platform_users (id, username, password_hash, role) VALUES ($1, $2, 'x', 'user')`, [actor, `crl-${tag}`]);
  for (const [id, code] of [[A, 'A'], [B, 'B']]) await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [id, `TEST-CRL-${code}-${tag}`]);
  for (const c of [A, B]) {
    await withTenantTransaction(c, async (tx) => { await seedCompanyAccountingDefaults(tx, c, actor); });
  }
  const idOf = async (c: string, code: string) => (await admin.query(`SELECT id FROM accounts WHERE company_id = $1 AND code = $2`, [c, code])).rows[0].id as string;
  const inactive = uuid(); const bOnly = await idOf(B, '1200');
  await withTenantTransaction(A, async (tx) => {
    await tx.query(`INSERT INTO accounts (id, company_id, code, name_ar, account_type, is_active, is_postable) VALUES ($1, $2, '1299', 'غير نشط', 'asset', false, true)`, [inactive, A]);
  });
  const ar = await idOf(A, '1200'); const rev = await idOf(A, '4100'); const header = await idOf(A, '1000');
  const exp = await idOf(A, '5100'); const liab = await idOf(A, '2100'); const revAcc = await idOf(A, '4200');
  const rejects = async (input: any) => { try { await settings.upsertSettings(actor, A, input); return false; } catch (e: any) { return e?.statusCode === 400 || /VALIDATION/.test(String(e?.code)); } };

  const s0 = await settings.getSettings(A);
  await check('CRL-1 the seeded receivable and sales revenue roles are returned by getSettings', s0.accountsReceivableAccountId === ar && s0.salesRevenueAccountId === rev, JSON.stringify({ ar: s0.accountsReceivableAccountId, rev: s0.salesRevenueAccountId }));
  const cleared = await settings.upsertSettings(actor, A, { accountsReceivableAccountId: null, salesRevenueAccountId: null } as any);
  await check('CRL-2 receivable and sales revenue roles can be cleared through the settings service', cleared.accountsReceivableAccountId === null && cleared.salesRevenueAccountId === null);
  const set = await settings.upsertSettings(actor, A, { accountsReceivableAccountId: ar, salesRevenueAccountId: rev } as any);
  await check('CRL-3 receivable and sales revenue roles can be saved and read back', set.accountsReceivableAccountId === ar && set.salesRevenueAccountId === rev);
  const untouched = await settings.upsertSettings(actor, A, { timezone: 'Africa/Cairo' });
  await check('CRL-4 saving unrelated settings keeps both roles', untouched.accountsReceivableAccountId === ar && untouched.salesRevenueAccountId === rev);

  await check('CRL-5 receivable role refuses an account of another company', await rejects({ accountsReceivableAccountId: bOnly }));
  await check('CRL-6 receivable role refuses a revenue account (wrong type)', await rejects({ accountsReceivableAccountId: revAcc }));
  await check('CRL-7 receivable role refuses an inactive account', await rejects({ accountsReceivableAccountId: inactive }));
  await check('CRL-8 receivable role refuses a header (non-postable) account', await rejects({ accountsReceivableAccountId: header }));
  await check('CRL-9 sales revenue role refuses an expense account', await rejects({ salesRevenueAccountId: exp }));
  await check('CRL-10 inventory adjustment role refuses a liability account', await rejects({ inventoryAdjustmentAccountId: liab }));
  await check('CRL-11 opening balance role refuses a revenue account', await rejects({ openingBalanceEquityAccountId: revAcc }));
  const after = await settings.getSettings(A);
  await check('CRL-12 refused saves changed nothing', after.accountsReceivableAccountId === ar && after.salesRevenueAccountId === rev);

  const fa = await idOf(A, '1600'); const acc = await idOf(A, '1650'); const dep = await idOf(A, '5400');
  const cls = await fixedAssets.createClass(A, { code: `FA-${tag}`, nameAr: 'فئة اختبار', assetAccountId: fa, accumDeprAccountId: acc, deprExpenseAccountId: dep }, actor);
  await check('CRL-13 the default 1600, 1650 and 5400 are accepted by a fixed-asset class', !!cls?.id, JSON.stringify(cls));
  const list = (await admin.query(`SELECT id, code, name_ar AS "nameAr", account_type AS "accountType", is_active AS "isActive", is_postable AS "isPostable" FROM accounts WHERE company_id = $1`, [A])).rows;
  const offered = (types: string[]) => usableAccounts(list as any, { field: 'x', labelAr: 'x', allowedTypes: types, requirePostable: true } as any).map((a: any) => a.code);
  await check('CRL-14 the fixed-asset class dropdowns offer the default accounts', offered(['asset']).includes('1600') && offered(['asset', 'liability']).includes('1650') && offered(['expense']).includes('5400'));

  // F-07: a system role that has only part of its default permissions is topped up (nothing removed)
  await defaultRoleService.bootstrapCompanyRoles(A);
  const cu = (await admin.query(`SELECT id FROM roles WHERE company_id = $1 AND code = 'company_user'`, [A])).rows[0].id as string;
  const defaults = ROLE_PERMISSIONS.company_user as string[];
  const permsOf = async () => (await admin.query(`SELECT permission_code AS code FROM role_permissions WHERE role_id = $1`, [cu])).rows.map((r: any) => r.code as string);
  const dropped = defaults[0];
  await admin.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = $2`, [cu, dropped]);
  const staleBefore = await permsOf();
  await withTenantTransaction(A, async (tx) => { await defaultRoleService.ensureSeeded(A, tx); });
  const healed = await permsOf();
  await check('CRL-15 a partially stale system role is topped up with the missing default permission', !staleBefore.includes(dropped) && healed.includes(dropped) && defaults.every((p) => healed.includes(p)), JSON.stringify({ dropped, staleBefore: staleBefore.length, healed: healed.length }));
  const extra = Object.values(PERMISSIONS).find((c) => !defaults.includes(c as string)) as string | undefined;
  if (extra) {
    await admin.query(`INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cu, extra]);
    await withTenantTransaction(A, async (tx) => { await defaultRoleService.bootstrapCompanyRoles(A, undefined, tx); });
    await check('CRL-16 the top-up never removes an extra permission', (await permsOf()).includes(extra));
  }

  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
