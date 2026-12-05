import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Regression guard for the fixed-asset lock scope.
 *
 * The old code took one exclusive company-wide advisory lock ('fa_depr:<company>') in every
 * asset operation, so two users touching different assets in the same company serialized.
 * Now per-asset operations take the SAME key in SHARED mode (they run concurrently) plus a
 * row lock on the asset itself, and only the depreciation run (postRun) takes it exclusively.
 * If someone switches a per-asset path back to the exclusive lock, this test fails.
 */
const source = readFileSync(
  fileURLToPath(new URL('../fixedAssetService.ts', import.meta.url)),
  'utf8'
);

describe('fixed asset lock scope', () => {
  it('takes the company lock in shared mode for per-asset operations', () => {
    const shared = source.match(/pg_advisory_xact_lock_shared\(hashtext\(\$1\)\)`, \['fa_depr:' \+ companyId\]/g) ?? [];
    expect(shared).toHaveLength(6);
  });

  it('keeps exactly one exclusive lock, for the depreciation run', () => {
    const exclusive = source.match(/pg_advisory_xact_lock\(hashtext\(\$1\)\)`, \['fa_depr:' \+ companyId\]/g) ?? [];
    expect(exclusive).toHaveLength(1);
    const idx = source.indexOf("['fa_depr:' + companyId]");
    const postRunIdx = source.indexOf('async postRun(');
    expect(postRunIdx).toBeGreaterThan(0);
    // the single exclusive occurrence must sit after postRun's declaration
    const exclusiveIdx = source.search(/pg_advisory_xact_lock\(hashtext\(\$1\)\)`, \['fa_depr:' \+ companyId\]/);
    expect(exclusiveIdx).toBeGreaterThan(postRunIdx);
    expect(idx).toBeGreaterThan(0);
  });

  it('row-locks the asset row in every per-asset operation', () => {
    const rowLocks = source.match(/WHERE a\.id = \$1 FOR UPDATE OF a/g) ?? [];
    expect(rowLocks.length).toBeGreaterThanOrEqual(6);
  });
});
