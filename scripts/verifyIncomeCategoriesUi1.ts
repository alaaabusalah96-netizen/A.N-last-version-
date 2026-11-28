import fs from 'fs';
import { check, summary } from './lib/testkit.js';
const read = (p: string) => fs.readFileSync(p, 'utf8');
const panel = read('src/components/accounting/PlCategoriesPanel.tsx');
const rep = read('src/components/accounting/ReportsPanel.tsx');
const ws = read('src/components/accounting/AccountingWorkspace.tsx');
async function main() {
  await check('IU1 classification panel uses the list and set APIs', panel.includes('/api/accounting/pl-categories') && panel.includes('/pl-category') && panel.includes("method: 'PUT'"));
  await check('IU2 only users who can create accounts get the selector; others read the category', panel.includes('canEdit ?') && ws.includes('canClassify={canCreateAccount}'));
  await check('IU3 income statement shows operating profit, profit before financing and income taxes, financing, taxes and the unclassified count', ['operatingProfit', 'profitBeforeFinancingAndIncomeTaxes', 'categories.financing', 'categories.incomeTaxes', 'unclassifiedAccounts'].every((k) => rep.includes(k)));
  await check('IU4 no technical keys shown to the user (category codes are mapped to Arabic labels)', panel.includes('income_taxes: \'ضرائب دخل\'') && !/>\s*(operating|investing|financing|income_taxes)\s*</.test(panel));
  await check('IU5 panel states that classification changes presentation only', panel.includes('يغيّر العرض فقط ولا يغيّر أي رصيد'));
  process.exit(summary().exitCode);
}
main();
