import fs from 'fs';
import path from 'path';
import { check, summary } from './lib/testkit.js';

/**
 * Scans the text a normal user can see (Arabic error messages thrown by services, and string literals inside screens)
 * for technical text: snake_case codes, standard paragraph codes, SQL or constraint words, stack text.
 * New work (fixed assets) must be clean. Other files are counted and listed in docs as known gaps, they do not fail this script.
 */
const TECH = [
  { name: 'snake_case code', re: /\b[a-z]{2,}(?:_[a-z0-9]{2,})+\b/ },
  { name: 'IAS/IFRS/EAS paragraph code', re: /\b(?:IAS|IFRS|EAS)\s*\d+\s*(?:فقرة|para)/i },
  { name: 'SQL or constraint text', re: /\b(?:violates|constraint|SELECT|INSERT|duplicate key|syntax error|TypeError|undefined|NOT IMPLEMENTED)\b/ },
];
function strings(src: string): string[] {
  const out: string[] = [];
  const re = /(['"])((?:\\.|(?!\1)[^\\\n])*)\1/g; let m: RegExpExecArray | null;
  while ((m = re.exec(src))) if (/[\u0600-\u06FF]/.test(m[2])) out.push(m[2]);
  return out;
}
function jsxText(src: string): string[] {
  const out: string[] = []; const re = />([^<>{}]*[\u0600-\u06FF][^<>{}]*)</g; let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}
function scan(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8'); const bad: string[] = [];
  for (const t of [...strings(src), ...(file.endsWith('.tsx') ? jsxText(src) : [])]) for (const k of TECH) if (k.re.test(t)) bad.push(`${k.name}: ${t.slice(0, 80)}`);
  return bad;
}
const strict = ['src/server/assets/fixedAssetService.ts', 'src/components/assets/FixedAssetsWorkspace.tsx'];
for (const f of strict) { const bad = scan(f); check(`UT ${f} shows no technical text to the user`, bad.length === 0, bad.slice(0, 5).join(' | ')); }
function walk(d: string, acc: string[] = []): string[] { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, acc); else if (/\.tsx?$/.test(e.name)) acc.push(p); } return acc; }
let total = 0; const per: string[] = [];
for (const f of [...walk('src/components'), ...walk('src/server')]) { if (strict.includes(f)) continue; const b = scan(f); if (b.length) { total += b.length; per.push(`${f} ${b.length}`); } }
console.log(`[INFO] known technical-text strings outside new work: ${total} in ${per.length} files`);
if (process.env.UT_LIST) console.log(per.join('\n'));
process.exit(summary().exitCode);
