import fs from 'fs';
import { check, summary } from './lib/testkit.js';
const read = (p: string) => fs.readFileSync(p, 'utf8');
const rep = read('src/components/accounting/ReportsPanel.tsx');
const view = read('src/components/accounting/ComparativeView.tsx');
async function main() {
  await check('CU1 income and balance views call the comparative APIs', rep.includes('/reports/income-statement-comparative') && rep.includes('/reports/balance-sheet-comparative'));
  await check('CU2 comparison is switched on by a labelled checkbox with optional prior dates', rep.includes('aria-label="مقارنة بفترة سابقة"') && rep.includes('aria-label="بداية فترة المقارنة"') && rep.includes('aria-label="تاريخ المقارنة"'));
  await check('CU3 the view shows current, prior and change columns and says how the prior period was chosen in Arabic', ['الحالي', 'السابق', 'الفرق'].every((k) => view.includes(k)) && view.includes('previous_calendar_months:') && view.includes("'نفس اليوم قبل سنة'"));
  await check('CU4 balance comparison shows assets, liabilities and equity', ['الأصول', 'الالتزامات', 'حقوق الملكية'].every((k) => view.includes(k)));
  process.exit(summary().exitCode);
}
main();
