// Verifies that every contract the code exposes to a test is still there.
//
// A test locates the app through a small set of contracts: a data-testid, a button's accessible name, a
// literal API path, an import of a source module. When a batch changes or removes one of them and the
// test still points at it, the test fails only after the push - twice on 2026-12-04 (batches 32 and 34
// each dropped data-testids that e2e specs and battery scripts locate). This script checks those
// contracts statically, on every push, before CI has to find them.
//
// Checked:
//   C1  every data-testid referenced in scripts/ or e2e/ exists in src/
//   C2  every literal accessible name in getByRole(..., { name: '...' }) exists in src/
//   C3  every literal /api/... path used in scripts/ or e2e/ exists in src/server (or is allowlisted)
//   C4  every relative import in scripts/ or e2e/ resolves to a real file
// An allowlist entry is only for a reference that is deliberately not a UI contract (a fixture id, an
// injection payload, a probe of a path that must NOT exist). Each one carries its reason.
import fs from 'fs';
import path from 'path';
import { check, summary } from './lib/testkit.js';

console.log('============================================================================');
console.log('=== VERIFYING 10: UI CONTRACT REFERENCES (testids, names, paths, imports) ===');
console.log('============================================================================');

const API_ALLOWLIST: Array<{ path: string; reason: string }> = [
  { path: '/api/cash/custodies/cus-pending-1/approve', reason: 'fixture id: the route is /custodies/:id/approve' },
  { path: '/api/purchasing/adjustment-notes', reason: 'route is mounted with its own prefix in purchasingRoutes.ts (/adjustment-notes)' },
  { path: '/api/sales/adjustment-notes', reason: 'route is mounted with its own prefix in salesRoutes.ts (/adjustment-notes)' },
  { path: '/api/roles', reason: 'probe of a path that must not exist as a top-level route' },
  { path: '/api/test', reason: 'probe path used to check the not-found handler' },
];

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readAll(files: string[]): string {
  return files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

function collect(regexes: RegExp[], text: string): Set<string> {
  const found = new Set<string>();
  for (const re of regexes) {
    for (const m of text.matchAll(re)) found.add(m[1]);
  }
  return found;
}

async function run() {
  const rootDir = process.cwd();
  const srcFiles = walk(path.join(rootDir, 'src'));
  // This checker is not a test: its own patterns would be read as references.
  const self = path.join(rootDir, 'scripts/verifyUiContractRefs1.ts');
  const testFiles = [...walk(path.join(rootDir, 'scripts')), ...walk(path.join(rootDir, 'e2e'))]
    .filter((f) => f !== self);
  const srcText = readAll(srcFiles);

  await check('C0: source and test trees are both present', srcFiles.length > 0 && testFiles.length > 0,
    `${srcFiles.length} source files, ${testFiles.length} test files`);

  // C1 - data-testid
  const testidRefs = new Set<string>();
  for (const f of testFiles) {
    const t = fs.readFileSync(f, 'utf8');
    for (const x of collect([
      /getByTestId\(\s*['"]([^'"]+)['"]/g,
      /data-testid="([^"]+)"/g,
      /testId:\s*['"]([^'"]+)['"]/g,
    ], t)) testidRefs.add(x);
  }
  // A reference containing regex or template syntax is a pattern, not a contract.
  const missingTestids = [...testidRefs]
    .filter((id) => !/[\\${}()[\]|+*?^]/.test(id))
    .filter((id) => !srcText.includes(`data-testid="${id}"`)).sort();
  await check(`C1: all ${testidRefs.size} data-testids the tests locate still exist in src/`,
    missingTestids.length === 0,
    missingTestids.length ? `missing: ${missingTestids.join(', ')}` : `${testidRefs.size} referenced`);

  // C2 - literal accessible names on getByRole
  const nameRefs = new Set<string>();
  for (const f of testFiles) {
    const t = fs.readFileSync(f, 'utf8');
    for (const x of collect([/getByRole\([^)]*?name:\s*['"]([^'"${}]{2,60})['"]/g], t)) nameRefs.add(x);
  }
  const missingNames = [...nameRefs].filter((n) => !srcText.includes(n)).sort();
  await check(`C2: all ${nameRefs.size} accessible names the tests locate still exist in src/`,
    missingNames.length === 0,
    missingNames.length ? `missing: ${missingNames.join(', ')}` : `${nameRefs.size} referenced`);

  // C3 - literal API paths
  const apiRefs = new Set<string>();
  for (const f of testFiles) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/['"`](\/api\/[^'"`]*)['"`]/g)) {
      const p = m[1].split('?')[0];
      // Template paths, header-injection payloads and other non-routes are not API contracts.
      if (p.includes('${') || /[\s\\]/.test(p)) continue;
      apiRefs.add(p);
    }
  }
  const allowed = new Set(API_ALLOWLIST.map((a) => a.path));
  const missingApis = [...apiRefs].filter((p) => !allowed.has(p) && !srcText.includes(p)).sort();
  await check(`C3: all ${apiRefs.size} literal API paths the tests call exist in src/server (${allowed.size} allowlisted)`,
    missingApis.length === 0,
    missingApis.length ? `missing: ${missingApis.join(', ')}` : `${apiRefs.size} referenced`);

  // C4 - relative imports resolve (import statements only, not strings that quote an import)
  const unresolved: string[] = [];
  for (const f of testFiles) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/^\s*import\s[^;]*?from\s+['"](\.[^'"]+)['"]/gm)) {
      const base = path.resolve(path.dirname(f), m[1]);
      const candidates = [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
      if (base.endsWith('.js')) {
        const stem = base.slice(0, -3);
        candidates.push(stem + '.ts', stem + '.tsx');
      }
      if (!candidates.some((c) => fs.existsSync(c))) unresolved.push(`${path.relative(rootDir, f)} -> ${m[1]}`);
    }
  }
  await check('C4: every relative import in scripts/ and e2e/ resolves to a real file',
    unresolved.length === 0,
    unresolved.slice(0, 8).join(' | ') || 'all resolved');

  // C5 - the app renders every amount field as a text input with inputMode="decimal" (so Arabic-Indic
  // digits work), never as input[type=number]. A test that still locates one by input[type=number]
  // times out - run 47295995282 failed exactly there. Locate those fields by testid, or by
  // input[inputmode=decimal] when any amount field will do.
  const numberLocators: string[] = [];
  for (const f of testFiles) {
    const t = fs.readFileSync(f, 'utf8');
    if (/locator\(\s*['"][^'"]*input\[type=number\]/.test(t)) numberLocators.push(path.relative(rootDir, f));
  }
  await check('C5: no test locates an amount field by input[type=number]',
    numberLocators.length === 0,
    numberLocators.join(', ') || 'none');

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyUiContractRefs1] Fatal error:', err);
  process.exit(1);
});
