import fs from 'fs';
import path from 'path';
import { check, summary } from './lib/testkit.js';

console.log('=== VERIFYING AN-ERP: AR RESOLVER NEVER GUESSES AN ASSET ACCOUNT (AN-AR-RESOLVER-1) ===');

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

async function run() {
  const resolver = read('src/server/accounting/arAccountResolver.ts');
  const invoice = read('src/server/sales/salesInvoiceService.ts');
  const returns = read('src/server/sales/salesReturnService.ts');
  const collection = read('src/server/sales/salesCollectionService.ts');

  // The one shared resolver: configured account, then the conventional 1200 / عملاء account, then refuse.
  await check(
    'AR-1 the shared resolver reads company settings first and the conventional 1200 / عملاء account second',
    resolver.includes('accounts_receivable_account_id') &&
      resolver.includes("code = '1200'") &&
      resolver.includes('%عملاء%') &&
      resolver.includes('resolveArAccountId')
  );

  // The defect: a third branch that debits whatever asset sorts first (cash 1100, inventory 1300, machinery).
  await check(
    'AR-2 the resolver has no "first active postable asset account" fallback',
    !/account_type = 'asset'\s+ORDER BY code ASC\s+LIMIT 1/.test(resolver) &&
      !/anyAsset/.test(resolver)
  );

  await check(
    'AR-3 the resolver refuses with a message that names the account to configure and the document that stopped',
    resolver.includes('ValidationError') &&
      resolver.includes('حساب العملاء') &&
      resolver.includes('${documentLabel}')
  );

  // Every posting path that resolves receivables must go through the shared resolver.
  const consumers: Array<[string, string]> = [
    ['sales invoices', invoice],
    ['sales returns', returns],
    ['sales collections', collection],
  ];
  for (const [label, source] of consumers) {
    await check(
      `AR-4 ${label} resolves receivables through the shared resolver`,
      source.includes("from '../accounting/arAccountResolver.js'") && source.includes('resolveArAccountId(companyId')
    );
    await check(
      `AR-5 ${label} contains no fallback to an arbitrary asset account`,
      !/account_type = 'asset'\s+ORDER BY code ASC/.test(source) && !/anyAsset/.test(source)
    );
  }

  // The aging report reads receivables through the same resolver: a COALESCE here made a missing
  // account NULL, every join miss, and the report show zero receivables with no explanation.
  const aging = read('src/server/sales/arAgingService.ts');
  await check(
    'AR-6 the AR aging report resolves receivables through the shared resolver instead of SQL COALESCE',
    aging.includes("from '../accounting/arAccountResolver.js'") &&
      aging.includes('resolveArAccountId(companyId, executor') &&
      !/COALESCE\(\s*\(SELECT accounts_receivable_account_id/.test(aging)
  );

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[AR RESOLVER VERIFY] unexpected error:', err);
  process.exit(1);
});
