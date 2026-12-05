import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * AN-NUMBERING-SINGLE-WRITER-1
 *
 * Every document type allocates through allocateDocumentNumber. Hand-written copies of the counter INSERT kept
 * drifting from the policy path: stocktakeService, approvalService and the draft-number fallback each carried
 * their own seed and their own pre-increment expression, so a fix to the allocator (pre-increment value, seed,
 * fiscal-year key) never reached them. This fails the moment a fourth copy appears.
 */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      sourceFiles(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

const root = process.cwd();
const policyPath = path.join(root, 'src/server/numbering/documentNumberingPolicy.ts');

describe('single counter writer', () => {
  it('only documentNumberingPolicy writes to accounting_sequences', () => {
    const offenders = sourceFiles(path.join(root, 'src'))
      .filter((f) => path.resolve(f) !== path.resolve(policyPath))
      .filter((f) => /INSERT\s+INTO\s+accounting_sequences/i.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f));
    expect(offenders).toEqual([]);
  });

  it('the document types that used to hand-roll it now call the allocator', () => {
    const expectations: Array<[string, RegExp]> = [
      ['src/server/inventory/stocktakeService.ts', /allocateDocumentNumber\(\s*tx,\s*companyId,\s*'stocktake'/],
      ['src/server/approvals/approvalService.ts', /allocateDocumentNumber\(\s*tx,\s*companyId,\s*`approval_policy:\$\{docType\}`/],
      ['src/server/lib/draftNo.ts', /allocateDocumentNumber\(\s*executor,\s*companyId,\s*`draft:\$\{docType\}`/],
    ];
    for (const [file, pattern] of expectations) {
      const text = fs.readFileSync(path.join(root, file), 'utf8');
      expect(pattern.test(text), `${file} must allocate through allocateDocumentNumber`).toBe(true);
    }
  });
});
