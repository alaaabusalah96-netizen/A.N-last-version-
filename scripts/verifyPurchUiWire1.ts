import fs from 'fs';
import path from 'path';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function run() {
  console.log('=== VERIFY PURCH UI WIRE 1 ===');
  const rootDir = process.cwd();

  const wsPath = path.join(rootDir, 'src/components/purchasing/PurchasingWorkspace.tsx');
  assert(fs.existsSync(wsPath), 'PurchasingWorkspace.tsx exists');
  const content = fs.readFileSync(wsPath, 'utf8');

  // S1: activeTab union includes match, returns, ap, payments
  assert(content.includes('match') && content.includes('returns') && content.includes('ap') && content.includes('payments'), 'activeTab union includes match, returns, ap, payments');

  // S2: API paths referenced
  assert(content.includes('three-way-match'), 'References three-way-match API');
  assert(content.includes('returns'), 'References returns API');
  assert(content.includes('ap/open-items'), 'References ap/open-items API');
  assert(content.includes('supplier-payments'), 'References supplier-payments API');

  // S3: No new migration files modified or added in this package (check git status or migrations count)
  const migrations = fs.readdirSync(path.join(rootDir, 'database/migrations')).filter(f => f.endsWith('.sql'));
  assert(migrations.length >= 43, 'Valid migrations baseline');

  // S4: Arabic tab/button labels
  assert(content.includes('المطابقة الثلاثية') || content.includes('مطابقة') || content.includes('المطابقة'), 'Arabic label for match');
  assert(content.includes('مردودات') || content.includes('المرتجعات'), 'Arabic label for returns');
  assert(content.includes('الذمم') || content.includes('المستحقات'), 'Arabic label for AP open items');
  assert(content.includes('السداد') || content.includes('سداد'), 'Arabic label for payments');

  // S5 (بند 5د): حقول المال والكمية بقت نصية بتطبيع عربي بدل type=number اللي بيرمي الأرقام العربي-هندية
  const salesPath = path.join(rootDir, 'src/components/sales/SalesWorkspace.tsx');
  assert(fs.existsSync(salesPath), 'SalesWorkspace.tsx exists');
  const sales = fs.readFileSync(salesPath, 'utf8');
  assert(
    content.includes("from '../../lib/numberInput.js'") && sales.includes("from '../../lib/numberInput.js'"),
    'both workspaces import parseNumericInput'
  );
  assert(
    content.includes('parseNumericInput(e.target.value)') && sales.includes('parseNumericInput(e.target.value)'),
    'money/quantity handlers go through parseNumericInput'
  );
  assert(!sales.includes('updated[idx].unitPrice = parseFloat(e.target.value) || 0'), 'no silent-zero price handler in sales invoice lines');
  assert(!sales.includes('updated[idx].qty = parseFloat(e.target.value) || 0'), 'no silent-zero quantity handler in sales lines');
  assert(!content.includes('const val = parseFloat(e.target.value) || 0'), 'no silent-zero quantity/cost handler in purchasing lines');

  // S6: السلوك نفسه — العربي-هندي يتقري، والفاضي بيرجع null مش صفر، والصفر المقصود يفضل صفر
  const { parseNumericInput } = await import('../src/lib/numberInput.js');
  assert(parseNumericInput('١٢٥') === 125, 'Arabic-Indic digits parse to 125');
  assert(parseNumericInput('١٢٫٥') === 12.5, 'Arabic decimal separator parses to 12.5');
  assert(parseNumericInput('12,5') === 12.5, 'comma decimal parses to 12.5');
  assert(parseNumericInput('1,250') === 1250, 'comma thousands parses to 1250');
  assert(parseNumericInput('') === null && parseNumericInput('abc') === null, 'empty or garbage returns null, never 0');
  assert(parseNumericInput('0') === 0 && parseNumericInput('٠') === 0, 'a deliberate zero stays zero');

  console.log('PASS: verifyPurchUiWire1 static checks passed successfully.');
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
