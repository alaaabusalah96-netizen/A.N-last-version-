import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe('multi-line stock document UI wiring', () => {
  it('modal posts header and lines to the documents endpoint for all four document types', () => {
    const src = read('src/components/inventory/StockDocumentModal.tsx');
    expect(src).toContain('/api/inventory/documents');
    for (const t of ['receipt', 'issue', 'adjustment', 'transfer']) expect(src).toContain(`'${t}'`);
    expect(src).toContain('lines:');
    expect(src).toContain('sourceWarehouseId');
    expect(src).toContain('destWarehouseId');
  });
  it('inventory workspace exposes the multi-line document button and refreshes after posting', () => {
    const src = read('src/components/inventory/InventoryWorkspace.tsx');
    expect(src).toContain('StockDocumentModal');
    expect(src).toContain('setShowDocumentModal(true)');
    expect(src).toContain('await loadData()');
  });
  it('document modal warns when a receipt would post to the adjustments account because no purchases-clearing account is set', () => {
    const src = read('src/components/inventory/StockDocumentModal.tsx');
    expect(src).toContain('purchasesClearingAccountId');
    expect(src).toContain('doc-receipt-no-clearing-warning');
    expect(src).toContain("docType === 'receipt' && clearingConfigured === false");
    expect(src).toContain("['PHYSICAL_COUNT', 'opening_count'].includes(costSource)");
  });
  it('movement modal shows server errors inside the modal and lists only eligible counter accounts', () => {
    const src = read('src/components/inventory/InventoryWorkspace.tsx');
    expect(src).toContain('movement-modal-error');
    expect(src).toContain('setMovementError(msg)');
    expect(src).toContain('/api/inventory/counter-accounts?companyId=');
    expect(src).toContain('counterAccounts.map((a)');
    const routes = read('src/server/routes/inventoryRoutes.ts');
    expect(routes).toContain("'/counter-accounts'");
    expect(routes).toContain('eligibleStockContraAccounts');
  });
  it('NRV panel lists only eligible accounts and explains the reversal cap', () => {
    const src = read('src/components/inventory/NrvPanel.tsx');
    expect(src).toContain('/api/inventory/nrv-accounts?companyId=');
    expect(src).toContain('lossAccounts.map(');
    expect(src).toContain('allowanceAccounts.map(');
    expect(src).toContain('nrv-reversal-cap-note');
    expect(src).toContain('nrv-no-account-guidance');
    expect(src).toContain('nrv-loss-account-note');
    expect(read('src/server/routes/inventoryRoutes.ts')).toContain("'/nrv-accounts'");
    expect(read('src/server/inventory/nrvService.ts')).toContain('nrvAccountProblem');
  });
  it('company settings warn when the purchases clearing account shares the payables account or name', () => {
    expect(read('src/components/companies/CompanySettingsPanel.tsx')).toContain('clearing-shares-payables-warning');
  });
  it('supplier invoice form starts with nothing selected and offers select-all, per-receipt select and a counter', () => {
    const src = read('src/components/purchasing/PurchasingWorkspace.tsx');
    expect(src).toContain('invoice-select-all');
    expect(src).toContain('invoice-select-counter');
    expect(src).toContain('qty: 0,\n            unitCost: l.unitCost,');
    expect(src).not.toContain('qty: l.remainingQty,');
  });
});
