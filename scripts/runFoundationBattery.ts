import { spawnSync } from 'child_process';
import path from 'path';
import fs from 'fs';

console.log('========================================');
console.log('=== RUNNING FOUNDATION TEST BATTERY ===');
console.log('========================================');

// FIX 8 — TEST SAFETY: Refuse remote database connections in test battery
function assertLoopbackHost(urlStr: string | undefined, varName: string) {
  if (!urlStr || urlStr.trim() === '') return;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname;
    const allowedLoopback = ['localhost', '127.0.0.1', '::1'];
    if (!allowedLoopback.includes(host)) {
      console.error(`\n[FATAL SAFETY ERROR] Remote database host detected in ${varName} ('${host}'). Foundation test battery runs destructively and is strictly forbidden from executing against non-loopback databases.`);
      process.exit(1);
    }
  } catch (err) {
    console.error(`[FATAL SAFETY ERROR] Invalid URL provided in ${varName}:`, err);
    process.exit(1);
  }
}

import { mapExitCodeToStatus } from './lib/foundationBatteryPolicy.js';
import { checkPgToolCompatibility, discoverTestSuites } from './helpers/pgPrerequisites.js';
import pg from 'pg';
import { buildPgConfig } from '../src/server/db/connection.js';

assertLoopbackHost(process.env.DATABASE_URL, 'DATABASE_URL');
assertLoopbackHost(process.env.MIGRATION_DATABASE_URL, 'MIGRATION_DATABASE_URL');

async function runBatteryPreflight() {
  const discovery = discoverTestSuites(process.cwd());
  console.log(
    `[Preflight] Test Discovery: ${discovery.totalUnitFiles} Vitest unit file(s), ${discovery.totalE2eFiles} Playwright E2E spec(s), overlap=${discovery.overlap.length}`
  );
  if (discovery.overlap.length > 0) {
    console.error(`[FATAL PREFLIGHT] Unit/E2E overlap detected: ${discovery.overlap.join(', ')}`);
    process.exit(1);
  }

  const probeUrl = (process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || '').trim();
  let serverVersionNum: string | null = null;
  if (probeUrl) {
    const client = new pg.Client({ ...buildPgConfig(probeUrl, process.env), connectionTimeoutMillis: 4000 });
    try {
      await client.connect();
      const res = await client.query<{ server_version_num: string }>('SHOW server_version_num;');
      serverVersionNum = res.rows[0]?.server_version_num ?? null;
    } catch (err: any) {
      console.warn(`[Preflight] Server version probe warning: ${err?.message || String(err)}`);
    } finally {
      await client.end().catch(() => {});
    }
  }

  const pgTools = checkPgToolCompatibility({ serverVersionNum });
  console.log(`[Preflight] PostgreSQL CLI Tools (${pgTools.status}): ${pgTools.reason}`);
}

await runBatteryPreflight();

// Every FAIL of the run, kept so the last lines of the log can list them all by name. A foundation
// run prints thousands of lines; the interesting ones used to be buried in the middle of it.
type BatteryFailure = { script: string; outputLine: number; sourceLine: number | null; text: string };
const batteryFailures: BatteryFailure[] = [];

function findSourceLine(fullPath: string, failText: string): number | null {
  try {
    const src = fs.readFileSync(fullPath, 'utf8').split('\n');
    const name = failText.split(' - ')[0].trim();
    // The check name may contain template parts; match on its longest literal stretch.
    const literal = name.split(/\$\{[^}]*\}|\([^)]*status=[^)]*\)/).sort((x, y) => y.length - x.length)[0].trim();
    if (literal.length < 8) return null;
    const idx = src.findIndex((l) => l.includes(literal));
    return idx >= 0 ? idx + 1 : null;
  } catch {
    return null;
  }
}

function collectBatteryFailures(script: string, fullPath: string, output: string, exitCode: number | null, status: string) {
  if (status === 'PASS' || status === 'SKIPPED') return;
  const lines = output.split(/\r?\n/);
  let found = 0;
  lines.forEach((line, i) => {
    const m = line.match(/^\[FAIL\]\s*(.*)$/);
    if (m) {
      found++;
      batteryFailures.push({ script, outputLine: i + 1, sourceLine: findSourceLine(fullPath, m[1]), text: m[1].trim().slice(0, 400) });
    }
  });
  if (found === 0) {
    const last = lines.map((l) => l.trim()).filter(Boolean).slice(-1)[0] || '(no output)';
    batteryFailures.push({ script, outputLine: lines.length, sourceLine: null, text: `${status}: exit ${exitCode}, no [FAIL] line. Last output line: ${last.slice(0, 300)}` });
  }
}

function printBatteryFailureSummary() {
  console.error('\n=== FAILURE SUMMARY (' + batteryFailures.length + ' entries) ===');
  for (const f of batteryFailures) {
    console.error(`${f.script} | output line ${f.outputLine} | source line ${f.sourceLine ?? '?'} | ${f.text}`);
  }
  console.error('=== END FAILURE SUMMARY ===');
}

const scripts = [
  'scripts/verifyP01Scaffold.ts',
  'scripts/verifyP02aDbFoundation.ts',
  'scripts/verifyP03AuthCore.ts',
  'scripts/verifyP04OrgRbac.ts',
  'scripts/verifyPublicAssets.ts',
  'scripts/verifyExecutorImports.ts',
  'scripts/verifyNoMemoryFallback.ts',
  'scripts/verifyFixRbacCompanies.ts',
  'scripts/verifyFixDbWiring.ts',
  'scripts/verifyRepair2.ts',
  'scripts/verifyPersistence.ts',
  'scripts/verifyTenantIsolation.ts',
  'scripts/verifyAuthSecurity.ts',
  'scripts/verifyRlsCoverage.ts',
  'scripts/verifyHttpSecurity.ts',
  'scripts/verifyRbacHttp.ts',
  'scripts/verifyMigrations.ts',
  'scripts/verifyCompanyAtomicity.ts',
  'scripts/verifyTenantHttp.ts',
  'scripts/verifyDbPrivileges.ts',
  'scripts/verifyForbiddenPatterns.ts',
  'scripts/verifyBatteryIntegrity.ts',
  'scripts/verifyUiContractRefs1.ts',
  'scripts/verifyDbConfig.ts',
  'scripts/verifyProvisioning.ts',
  'scripts/verifyRoleGuard.ts',
  'scripts/verifyExecutorLifecycle.ts',
  'scripts/verifyDataApiGuard.ts',
  'scripts/verifyTenantScopeMiddleware.ts',
  'scripts/verifyMigration010.ts',
  'scripts/verifyP05AccountingCore.ts',
  'scripts/verifyUiShell1.ts',
  'scripts/verifyFixAccountingRbac1.ts',
  'scripts/verifyFixAccountingUiGates1.ts',
  'scripts/verifyIdentityUsers1.ts',
  'scripts/verifyCompanySettings1.ts',
  'scripts/verifyP0SecurityFix1b.ts',
  'scripts/verifyP0Verify1.ts',
  'scripts/verifyP1aDesign1.ts',
  'scripts/verifyP1bLedgerGuarantees1.ts',
  'scripts/verifyP1cOrgUnits1.ts',
  'scripts/verifyP1dAccountingUi1.ts',
  'scripts/verifyP1bLedgerHardening1.ts',
  'scripts/verifyP1cOrgIntegrity1.ts',
  'scripts/verifyFixLedgerOrgFollowup1.ts',
  'scripts/verifyPgIntegrationSmoke1.ts',
  'scripts/verifyPgSmokeLiveCi1.ts',
  'scripts/verifyInvCore1.ts',
  'scripts/verifyInvTransfer1.ts',
  'scripts/verifyInvItemCard1.ts',
  'scripts/verifyInvAtomicBalance1.ts',
  'scripts/verifyStockDocuments1.ts',
  'scripts/verifyPurchCore1.ts',
  'scripts/verifyFixN1OrgScopeStatus1.ts',
  'scripts/verifyFixN2CompositeFkLedger1.ts',
  'scripts/verifyFixN2CompositeFkInvPurch1.ts',
  'scripts/verifyFixGrnSequence1.ts',
  'scripts/verifyFixGrnGlPost1.ts',
  'scripts/verifyConfigPlatformArch1.ts',
  'scripts/verifyPgIntegrationProof2.ts',
  'scripts/verifyOrgScopeOnLedger1.ts',
  'scripts/verifyP1FoundationClose1.ts',
  'scripts/verifyFixVerifyMigrateScope1.ts',
  'scripts/verifyCiProofWire1.ts',
  'scripts/verifyCiPostgresSsl1.ts',
  'scripts/verifyDbSslPolicy2.ts',
  'scripts/verifyDbSslDisableScope1.ts',
  'scripts/verifyCiBootstrapRoles1.ts',
  'scripts/verifyCiGuardRlsAutoEnable1.ts',
  'scripts/verifyCiRestoreSimulateManagedPg1.ts',
  'scripts/verifyCiMissingScriptsRestore1.ts',
  'scripts/verifyProvisionRoleMissingRolesFix1.ts',
  'scripts/verifyProvisioningHangGuard1.ts',
  'scripts/verifyScramVerifierFormat1.ts',
  'scripts/verifyFixAbd1.ts',
  'scripts/verifyAbd1LiveProof.ts',
  'scripts/verifyMigrationChecksums1.ts',
  'scripts/verifyFoundationGateClose1.ts',
  'scripts/verifyAccountingPeriodsEnforce1.ts',
  'scripts/verifyAccountingPeriodsHarden1.ts',
  'scripts/verifyAccountingPeriodsNoOverlap1.ts',
  'scripts/verifyAdjustmentNotes1.ts',
  'scripts/verifyAdjustmentNotesHttp1.ts',
  'scripts/verifyAdjustmentNotesUi1.ts',
  'scripts/verifyC2HttpProof1.ts',
  'scripts/verifyFix025CompositeFkGrnSettings1.ts',
  'scripts/verifyAuditExplicitTx1.ts',
  'scripts/verifyUiCompanySettingsAccounts1.ts',
  'scripts/verifyFixSettingsFkNullSemantics1.ts',
  'scripts/verifyNumericQtyCost1.ts',
  'scripts/verifyGrnGlOrderAndMe1.ts',
  'scripts/verifyWaveACompletion1.ts',
  'scripts/verifyDbModeFailClosed1.ts',
  'scripts/verifyMoneyPrecision1.ts',
  'scripts/verifyGrnIntegrity1.ts',
  'scripts/verifyConfigHardening1.ts',
  'scripts/verifyFinancialReports1.ts',
  'scripts/verifyFinancialReportsLive1.ts',
  'scripts/verifyConfigUi1.ts',
  'scripts/verifyConfigGrnFormAndResolve1.ts',
  'scripts/verifyConfigGrnAccountIntegrity2.ts',
  'scripts/verifyConfigValidationSemantics3.ts',
  'scripts/verifyConfigCenter4.ts',
  'scripts/verifyDynamicRoles5.ts',
  'scripts/verifyUserScopeIsolation6.ts',
  'scripts/verifyGlMappingEvents7.ts',
  'scripts/verifyCustomFields8.ts',
  'scripts/verifyRbacAssignment9.ts',
  'scripts/verifyRbacSameCompanyFk1.ts',
  'scripts/verifyUserCreationAtomicity1.ts',
  'scripts/verifyAuditGovernance1.ts',
  'scripts/verifySidebarLayout1.ts',
  'scripts/verifyDocsConsistency1.ts',
  'scripts/verifyP2PCycle1.ts',
  'scripts/verifyGrnBatchEquiv1.ts',
  'scripts/verifyStocktake1.ts',
  'scripts/verifyCostCenterIssue1.ts',
  'scripts/verifyStockExpiry1.ts',
  'scripts/verifyCompanyGroups1.ts',
  'scripts/verifyGroupTransfers1.ts',
  'scripts/verifyIntegratedCycle1.ts',
  'scripts/verifyNrv1.ts',
  'scripts/verifyNrvHttp1.ts',
  'scripts/verifyStandards1.ts',
  'scripts/verifyStandards2.ts',
  'scripts/verifyFixedAssets1.ts',
  'scripts/verifyFixedAssets2.ts',
  'scripts/verifyFixedAssets3.ts',
  'scripts/verifyFixedAssets4.ts',
  'scripts/verifyFixedAssets5.ts',
  'scripts/verifyFixedAssets6.ts',
  'scripts/verifyFixedAssets7.ts',
  'scripts/verifyFixedAssets8.ts',
  'scripts/verifyGrnPoLink1.ts',
  'scripts/verifyGrnPoLinkHttp1.ts',
  'scripts/verifySupplierCreditApplication1.ts',
  'scripts/verifyJournalStockReverseGuard1.ts',
  'scripts/verifyManualReceiptGrni1.ts',
  'scripts/verifyStockDocumentReversal1.ts',
  'scripts/verifyStockDocumentReversalCost1.ts',
  'scripts/verifyStockDocumentReversalChain1.ts',
  'scripts/verifyEligibleCounterAccounts1.ts',
  'scripts/verifyIncomeCategories1.ts',
  'scripts/verifyIncomeCategoriesUi1.ts',
  'scripts/verifyComparativeReports1.ts',
  'scripts/verifyComparativeReportsUi1.ts',
  'scripts/verifyStockAccountGuard1.ts',
  'scripts/verifyStockContraPnlGuard1.ts',
  'scripts/verifyUiNoTechText1.ts',
  'scripts/verifyLoginA11y1.ts',
  'scripts/verifyPwaInstallable1.ts',
  'scripts/verifyFixedAssetsUi1.ts',
  'scripts/verifyStandardsUi1.ts',
  'scripts/verifyPurchPo1.ts',
  'scripts/verifyPurchGrnPoLink1.ts',
  'scripts/verifyPurchPoCi1.ts',
  'scripts/verifyPurchInvoice1.ts',
  'scripts/verifyPurchInvoiceOverQty1.ts',
  'scripts/verifySessionIdle1.ts',
  'scripts/verifyAuditLogsRls1.ts',
  'scripts/verifyStockDocumentReversalMulti1.ts',
  'scripts/verifySingleLineDocument1.ts',
  'scripts/verifyStockOrgUnit1.ts',
  'scripts/verifyDocumentOrgUnit1.ts',
  'scripts/verifyOrgUnitGaps1.ts',
  'scripts/verifyDraftNo1.ts',
  'scripts/verifyPurch3Way1.ts',
  'scripts/verifyPurchReturn1.ts',
  'scripts/verifyApOpenItems1.ts',
  'scripts/verifyArAdjustmentNotes1.ts',
  'scripts/verifyFunctionSearchPath1.ts',
  'scripts/verifyGroupTransferRls1.ts',
  'scripts/verifyRlsPolicyScope1.ts',
  'scripts/verifyGroupTransferCancel1.ts',
  'scripts/verifyGroupTransferCancelPg1.ts',
  'scripts/verifyGroupTransferUpdateGuardPg1.ts',
  'scripts/verifyStockContraPg1.ts',
  'scripts/verifyDefaultChartPg1.ts',
  'scripts/verifyNumberInputArabic1.ts',
  'scripts/verifyPurchPay1.ts',
  'scripts/verifyInvDocNo1.ts',
  'scripts/verifyPurchUiWire1.ts',
  'scripts/verifyCashCustodyCore1.ts',
  'scripts/verifyCashCustodyLifecycle1.ts',
  'scripts/verifyCashCustodyUi1.ts',
  'scripts/verifyCashCustodyUi2.ts',
  'scripts/verifyApprovalEngine1.ts',
  'scripts/verifyApprovalHttp1.ts',
  'scripts/verifyCustodyApproval1.ts',
  'scripts/verifyCustodyShortageSettlement1.ts',
  'scripts/verifyCashVouchersReports1.ts',
  'scripts/verifyCashHttp1.ts',
  'scripts/verifyCashPeriodReport1.ts',
  'scripts/verifyBootstrapAdmin1.ts',
  'scripts/verifySmokeLedgerApi1.ts',
  'scripts/verifyPurchInvoiceRace1.ts',
  'scripts/verifySalesDocRace1.ts',
  'scripts/verifySalesReturnBranch1.ts',
  'scripts/verifyCustomersImport1.ts',
  'scripts/verifyItemsImport1.ts',
  'scripts/verifyDoublePosting1.ts',
  'scripts/verifyOrderReservation1.ts',
  'scripts/verifyCompanyContext1.ts',
  'scripts/verifyAuditDenials1.ts',
  'scripts/verifyCashFkHardening1.ts',
  'scripts/verifySalesCycle1.ts',
  'scripts/verifyArResolver1.ts',
  'scripts/verifyBankReconcile1.ts',
  'scripts/verifyCogsMapping.ts',
  'scripts/verifyReservedRoleAccounts.ts',
  'scripts/verifyYearClose1.ts',
  'scripts/verifyYearCloseLedger1.ts',
  'scripts/verifyMigration110OldData1.ts',
  'scripts/verifyBankReferenceNormalize1.ts',
  'scripts/verifySupplierCreditRefund1.ts',
  'scripts/verifySupplierCreditNote1.ts',
  'scripts/verifySupplierAdjustmentValuation1.ts',
  'scripts/verifyScnValuation1.ts',
  'scripts/verifyTbUnassigned1.ts',

  'scripts/verifyPurchCreditUi1.ts',

  'scripts/verifyPurchReturnPrefill1.ts',

  'scripts/verifyStaticCache1.ts',

  'scripts/verifyCspHeaders1.ts',
  'scripts/verifyContrast1.ts',
  'scripts/verifyManifest1.ts',
  'scripts/verifyReportsOps1.ts',
  'scripts/verifyDbModesScope1.ts',
  'scripts/verifyBackupRestore1.ts',
  'scripts/verifyMonitoringSupport1.ts',
  'scripts/verifyMonitoringLive1.ts',
  'scripts/verifyCustodyVouchers1.ts',
  'scripts/verifyCustodyP2a1.ts',
  'scripts/verifyCustodyP2a2_1.ts',
  'scripts/verifyCustodyLimit1.ts',
  'scripts/verifyFleet1.ts',
  'scripts/verifyFleetTrips1.ts',
  'scripts/verifyFleetExpenses1.ts',
  'scripts/verifyFleetExpenseLines1.ts',
  'scripts/verifyFleetCustody1.ts',
  'scripts/verifyFleetDriver1.ts',
  'scripts/verifyFleetGps1.ts',
  'scripts/verifyFleetMaintenance1.ts',
  'scripts/verifyCashPickers1.ts',
  'scripts/verifyStockDocUi1.ts',
  'scripts/verifyDocumentLimits1.ts',
  'scripts/verifyCashVoucherLines1.ts',
  'scripts/verifySalesCollectionLines1.ts',
  'scripts/verifySupplierPaymentLines1.ts',
  'scripts/verifyFleetUi1.ts',
  'scripts/verifyCustodyPeriodLock1.ts',
  'scripts/verifyCustodyOrgUnits1.ts',
  'scripts/verifyUxFoundation1.ts',
  'scripts/verifyCompositeFkSetNull1.ts',
  'scripts/verifySalesCogsVat1.ts',
  'scripts/verifyCogsReversalIntegrity1.ts',
  'scripts/verifySalesDirectInvoiceStock1.ts',
  'scripts/verifyStockMovementSign1.ts',
  'scripts/verifyPurch3WayPostGate1.ts',
  'scripts/verifyValuation7b1.ts',
  'scripts/verifyValuationNumericMatrix1.ts',
  'scripts/verifyPurchPriceException1.ts',
  'scripts/verifyPurchPriceExceptionDbGuards1.ts',
  'scripts/verifyTriggerSearchPath115.ts',
  'scripts/verifyEndpointPermissionMatrix.ts',
  'scripts/verifyApiErrorMessage1.ts',
  'scripts/verifyInternalErrorDiagnostics1.ts',
  'scripts/verifyGroupMembersForceRls1.ts',
  'scripts/verifyFixedAssetBackfillPg1.ts',
  'scripts/verifyCompanyRolesPg1.ts',
  'scripts/verifyFillRolesPg1.ts',
  'scripts/verifyGroupReadScopePg1.ts',
  'scripts/verifyOutboxRetentionPg1.ts',
];

export interface BatteryItemReport {
  script: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'SKIPPED';
  durationMs: number;
  exitCode: number | null;
  failureReason?: string;
}

export interface BatteryReport {
  timestamp: string;
  environment: {
    nodeEnv: string;
    hasDatabaseUrl: boolean;
    requireDb: boolean;
    isCi: boolean;
  };
  summary: {
    total: number;
    passed: number;
    failed: number;
    blocked: number;
    skipped: number;
  };
  results: BatteryItemReport[];
}

const runResults: BatteryItemReport[] = [];
let passedScripts = 0;
let failedScripts = 0;
let blockedScripts = 0;
let skippedScripts = 0;

const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
const logLines: string[] = [];

function sanitizeMessage(msg: string): string {
  return msg
    .replace(/postgresql:\/\/[^@\s]+@[^\s]+/gi, 'postgresql://[REDACTED_AUTH]@[HOST]')
    .replace(/password=[^\s]+/gi, 'password=[REDACTED]')
    .replace(/secret=[^\s]+/gi, 'secret=[REDACTED]');
}

for (const script of scripts) {
  console.log(`\n--- Running: ${script} ---`);
  const fullPath = path.resolve(process.cwd(), script);

  const startTime = Date.now();
  const result = spawnSync(tsxBin, [fullPath], {
    stdio: 'pipe',
    encoding: 'utf8',
    env: process.env,
  });
  const durationMs = Date.now() - startTime;

  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  const combinedOutput = `${stdout}\n${stderr}`;

  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);

  const exitCode = result.status;
  const status = mapExitCodeToStatus(exitCode);
  collectBatteryFailures(script, fullPath, combinedOutput, exitCode, status);
  let failureReason: string | undefined = undefined;

  if (status === 'PASS') {
    passedScripts++;
  } else if (status === 'BLOCKED') {
    blockedScripts++;
    const match = combinedOutput.match(/\[BLOCKED\]\s*([^\r\n]+)/);
    failureReason = match ? sanitizeMessage(match[1].trim()) : 'Test prerequisites unfulfilled (BLOCKED)';
  } else if (status === 'SKIPPED') {
    skippedScripts++;
    const match = combinedOutput.match(/\[SKIPPED\]\s*([^\r\n]+)/);
    failureReason = match ? sanitizeMessage(match[1].trim()) : 'Permitted test skip condition (SKIPPED)';
  } else {
    failedScripts++;
    const match = combinedOutput.match(/\[FAIL\]\s*([^\r\n]+)/);
    failureReason = match ? sanitizeMessage(match[1].trim()) : `Script exited with non-zero code ${exitCode}`;
  }

  runResults.push({
    script,
    status,
    durationMs,
    exitCode,
    failureReason,
  });

  logLines.push(`[${status}] ${script} (${durationMs}ms, exit ${exitCode})${failureReason ? ' - ' + failureReason : ''}`);
}

const isDbRequired = process.env.REQUIRE_DB === '1' || process.env.REQUIRE_DB === 'true' || process.env.CI === 'true';

console.log('\n======================================================');
console.log('=== FOUNDATION BATTERY SUMMARY                      ===');
console.log('======================================================');
console.log('| Script                             | Status    | Time   | Exit |');
console.log('|------------------------------------|-----------|--------|------|');
for (const r of runResults) {
  const scriptName = r.script.padEnd(34, ' ');
  const statusStr = r.status.padEnd(9, ' ');
  const timeStr = `${r.durationMs}ms`.padStart(6, ' ');
  const exitStr = String(r.exitCode ?? 'ERR').padStart(4, ' ');
  console.log(`| ${scriptName} | ${statusStr} | ${timeStr} | ${exitStr} |`);
}
console.log('======================================================');
console.log(`Total Scripts: ${scripts.length} | Passed: ${passedScripts} | Failed: ${failedScripts} | Blocked: ${blockedScripts} | Skipped: ${skippedScripts}`);

const reportData: BatteryReport = {
  timestamp: new Date().toISOString(),
  environment: {
    nodeEnv: process.env.NODE_ENV || 'development',
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim() !== ''),
    requireDb: isDbRequired,
    isCi: process.env.CI === 'true',
  },
  summary: {
    total: scripts.length,
    passed: passedScripts,
    failed: failedScripts,
    blocked: blockedScripts,
    skipped: skippedScripts,
  },
  results: runResults,
};

const testReportsDir = path.resolve(process.cwd(), '.test-reports');
if (!fs.existsSync(testReportsDir)) {
  fs.mkdirSync(testReportsDir, { recursive: true });
}

const jsonReportPath = path.join(testReportsDir, 'report.json');
fs.writeFileSync(jsonReportPath, JSON.stringify(reportData, null, 2), 'utf8');

const logReportPath = path.join(testReportsDir, 'battery.log');
const logContent = [
  '=== FOUNDATION BATTERY TEST EXECUTION LOG ===',
  `Timestamp: ${reportData.timestamp}`,
  `Total: ${scripts.length} | Passed: ${passedScripts} | Failed: ${failedScripts} | Blocked: ${blockedScripts} | Skipped: ${skippedScripts}`,
  `Require DB: ${isDbRequired}`,
  '',
  ...logLines,
].join('\n');
fs.writeFileSync(logReportPath, logContent, 'utf8');

const summaryMdPath = path.join(testReportsDir, 'summary.md');
const summaryMdContent = [
  '# Foundation Battery Test Summary',
  `Timestamp: ${reportData.timestamp}`,
  '',
  `Total: ${scripts.length} | Passed: **${passedScripts}** | Failed: **${failedScripts}** | Blocked: **${blockedScripts}** | Skipped: **${skippedScripts}**`,
  '',
  '| Script | Status | Time | Exit |',
  '|---|---|---|---|',
  ...runResults.map((r) => `| \`${r.script}\` | **${r.status}** | ${r.durationMs}ms | ${r.exitCode} |`),
].join('\n');
fs.writeFileSync(summaryMdPath, summaryMdContent, 'utf8');

console.log(`\nArtifact reports generated in .test-reports/\n- report.json\n- battery.log\n- summary.md`);

if (failedScripts > 0) {
  console.error('\n[BATTERY ERROR] One or more test scripts FAILED.');
  printBatteryFailureSummary();
  process.exit(1);
}

if (isDbRequired && (blockedScripts > 0 || skippedScripts > 0)) {
  console.error('\n[BATTERY ERROR] REQUIRE_DB=1 or CI=true is set, but test scripts reported BLOCKED or SKIPPED.');
  printBatteryFailureSummary();
  process.exit(1);
}

if (blockedScripts > 0 || skippedScripts > 0) {
  console.log('\n[BATTERY INFO] All tests passed or cleanly blocked/skipped due to missing local database.');
  process.exit(blockedScripts > 0 ? 2 : 3);
}

process.exit(0);
