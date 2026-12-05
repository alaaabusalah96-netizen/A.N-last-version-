import fs from 'fs';
import path from 'path';

async function runVerification() {
  console.log('=== RUNNING GRN ATOMIC SEQUENCE VERIFICATION (AN-FIX-GRN-SEQUENCE-1) ===');
  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, message: string) {
    if (condition) {
      console.log(`[PASS] ${message}`);
      passed++;
    } else {
      console.error(`[FAIL] ${message}`);
      failed++;
    }
  }

  const root = process.cwd();

  // Comments are stripped from every file this check reads: a commented-out statement must never satisfy a check,
  // and a comment must never be what makes one fail.
  const stripComments = (text: string) =>
    text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

  const readSource = (rel: string) => {
    const abs = path.join(root, rel);
    return fs.existsSync(abs) ? stripComments(fs.readFileSync(abs, 'utf8')) : '';
  };

  // S1: grnService.ts does not contain Date.now for GRN numbering
  const grnServiceContent = readSource('src/server/purchasing/grnService.ts');
  const hasDateNowForGrn = grnServiceContent.includes('Date.now()');
  assert(!hasDateNowForGrn, 'S1: grnService.ts does not use Date.now() for GRN numbers');

  // S2: grnService.ts uses allocateSequenceNumber with 'goods_receipt' and 'GRN'
  const usesAllocateSeq = grnServiceContent.includes('allocateSequenceNumber') &&
                          grnServiceContent.includes('goods_receipt') &&
                          grnServiceContent.includes('GRN');
  assert(usesAllocateSeq, 'S2: grnService.ts invokes allocateSequenceNumber with goods_receipt and GRN inside transaction');

  // S3: the counter moved out of journalRepository into the numbering policy, so this checks the guarantee where
  // it now lives rather than the old file text. "One statement" alone is not the guarantee: the number must be
  // taken inside the document's transaction, two concurrent callers must never read the same value, and the value
  // returned must be the PRE-increment one — RETURNING next_value after DO UPDATE hands back the NEW value, which
  // would print 000002 for the first GRN and shift every number after it.
  const journalRepoContent = readSource('src/server/accounting/journalRepository.ts');
  // Scoped to the allocateSequenceNumber method itself: journalRepository has other methods (createDraft) that
  // also take a customExecutor, and matching anywhere in the file let this check pass after the allocation
  // method had lost its own executor branch.
  const allocateSequenceMethod = (() => {
    const start = journalRepoContent.indexOf('async allocateSequenceNumber(');
    if (start < 0) return '';
    const rest = journalRepoContent.slice(start);
    // The method body itself contains "async (executor) =>" arrow functions, so the end marker has to be the next
    // method or docblock at two-space indentation, not the next occurrence of the word "async".
    const cut = rest.slice(10).search(/\n {2}(?:async |\/\*\*)/);
    return cut >= 0 ? rest.slice(0, 10 + cut) : rest;
  })();
  const delegatesToNumberingPolicy = allocateSequenceMethod.includes('allocateDocumentNumber');

  const numberingPolicyPath = path.join(root, 'src/server/numbering/documentNumberingPolicy.ts');
  const policyFileExists = fs.existsSync(numberingPolicyPath);
  assert(policyFileExists, 'S3a: src/server/numbering/documentNumberingPolicy.ts exists');

  // Read only when the file is there: a missing file must fail S3a cleanly instead of throwing a stack trace
  // that hides which guarantee is missing.
  const policy = policyFileExists ? stripComments(fs.readFileSync(numberingPolicyPath, 'utf8')) : '';

  const allocatesOnCounter = /INSERT\s+INTO\s+accounting_sequences/i.test(policy);
  const conflictUpdateReturning = /ON\s+CONFLICT\s*\([^)]*\)\s*DO\s+UPDATE[\s\S]{0,400}?RETURNING/i.test(policy);
  const returnsPreIncrement = /RETURNING[\s\S]{0,120}?next_value\s*-\s*1/i.test(policy);
  const returnsRawNextValue = /RETURNING\s+next_value\s*(,|AS\b|$)/im.test(policy);
  const readThenWriteOnCounter = /SELECT[\s\S]{0,200}?FROM\s+accounting_sequences[\s\S]{0,200}?FOR\s+UPDATE/i.test(policy);
  const usesAllocatedValue = /parseInt\(\s*res\.rows\[0\]\.allocated\s*,\s*10\s*\)/.test(policy);
  // The INSERT branch seeds the very first counter row with next_value = 2, which is what makes the first
  // allocation (next_value - 1) equal 1. Seeding it with 1 would silently start every document type at 000000.
  const seedsFirstCounterAtTwo = /THEN\s+2\b/.test(policy);
  // journalRepository must hand the caller's executor to the policy. Without that call shape the number is taken
  // on a fresh connection, i.e. outside the document transaction, and the row lock cannot serialize the posting.
  const passesExecutorToPolicy = /allocateDocumentNumber\(\s*executor\s*,/.test(allocateSequenceMethod);
  const hasCustomExecutorBranch = /if\s*\(\s*customExecutor\s*\)\s*\{\s*return\s+await\s+run\(\s*customExecutor\s*\)/.test(allocateSequenceMethod);
  const grnPassesTransaction = /allocateSequenceNumber\(\s*companyId\s*,\s*'goods_receipt'\s*,\s*'GRN'\s*,\s*tx\s*\)/.test(
    grnServiceContent
  );

  assert(
    delegatesToNumberingPolicy && passesExecutorToPolicy && hasCustomExecutorBranch,
    'S3b: journalRepository.allocateSequenceNumber delegates to allocateDocumentNumber(executor, ..) and honours a caller-supplied executor (if (customExecutor))'
  );
  assert(
    allocatesOnCounter && conflictUpdateReturning,
    'S3c: documentNumberingPolicy allocates from accounting_sequences with one atomic INSERT .. ON CONFLICT .. DO UPDATE .. RETURNING'
  );
  assert(
    !readThenWriteOnCounter,
    'S3d: documentNumberingPolicy never reads the counter with SELECT .. FOR UPDATE before writing'
  );
  assert(
    returnsPreIncrement && !returnsRawNextValue,
    'S3e: the allocated number is the PRE-increment value (RETURNING next_value - 1), never the post-increment next_value'
  );
  assert(
    seedsFirstCounterAtTwo,
    'S3e2: the first counter row is seeded with next_value = 2, so the first allocation is 1 (000001), not 0'
  );
  assert(usesAllocatedValue, 'S3f: the policy takes the number from rows[0].allocated (the pre-increment value)');
  assert(
    grnPassesTransaction,
    'S3g: grnService takes the number inside the document transaction (allocateSequenceNumber(companyId, goods_receipt, GRN, tx))'
  );

  // S4: AI_PROJECT_STATE.md records AN-FIX-GRN-SEQUENCE-1
  const statePath = path.join(root, 'docs/foundation/AI_PROJECT_STATE.md');
  const stateContent = fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : '';
  const hasStateRecord = stateContent.includes('AN-FIX-GRN-SEQUENCE-1');
  assert(hasStateRecord, 'S4: AI_PROJECT_STATE.md records AN-FIX-GRN-SEQUENCE-1');

  console.log(`Summary -> Passed: ${passed} | Failed: ${failed}`);
  if (failed > 0) {
    process.exit(1);
  }
}

runVerification().catch((err) => {
  console.error('Verification error:', err);
  process.exit(1);
});
