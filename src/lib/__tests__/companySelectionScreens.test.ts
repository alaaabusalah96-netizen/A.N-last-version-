import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// Per-screen guard: every company-scoped screen must restore the user's own choice, persist it,
// and never fall back to the first company in the list (a guessed company means wrong-tenant writes).
const screens: Array<{ file: string; key: string }> = [
  { file: 'src/components/sales/SalesWorkspace.tsx', key: 'an.sales.selectedCompanyId' },
  { file: 'src/components/inventory/InventoryWorkspace.tsx', key: 'an.inventory.selectedCompanyId' },
  { file: 'src/components/cash/CashCustodyWorkspace.tsx', key: 'an.cash.selectedCompanyId' },
  { file: 'src/components/accounting/AccountingWorkspace.tsx', key: 'an.accounting.selectedCompanyId' },
  { file: 'src/components/users/UsersAdminWorkspace.tsx', key: 'an.users.selectedCompanyId' },
  { file: 'src/components/rbac/RolesPanel.tsx', key: 'an.rbac.selectedCompanyId' },
  { file: 'src/components/org/OrgUnitsPanel.tsx', key: 'an.org.selectedCompanyId' },
  { file: 'src/components/config/ConfigPlatformPanel.tsx', key: 'an.config.selectedCompanyId' },
  { file: 'src/components/customization/CustomFieldsPanel.tsx', key: 'an.customization.selectedCompanyId' },
  { file: 'src/components/companies/CompanySettingsPanel.tsx', key: 'an.companies.selectedCompanyId' },
  { file: 'src/components/purchasing/PurchasingWorkspace.tsx', key: 'an.purchasing.selectedCompanyId' },
];

const read = (f: string) => fs.readFileSync(path.resolve(process.cwd(), f), 'utf8');

describe('company-scoped screens', () => {
  for (const { file, key } of screens) {
    it(`${path.basename(file)} restores and persists the user's company instead of defaulting to the first`, () => {
      const src = read(file);
      expect(src).not.toMatch(/setSelectedCompanyId\((list|companies)\[0\]\.id\)/);
      expect(src).toContain('resolveCompanySelection(');
      expect(src).toContain(key);
      expect(src).toContain('writeStoredCompanyId(');
    });
  }

  it('every screen uses its own storage key', () => {
    const keys = screens.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('the two writing screens gate writes on a confirmed company', () => {
    for (const file of ['src/components/sales/SalesWorkspace.tsx', 'src/components/inventory/InventoryWorkspace.tsx']) {
      const src = read(file);
      expect(src).toContain('isCompanyConfirmed(companies, selectedCompanyId)');
      expect(src).toContain('canWriteConfirmed');
    }
  });
});
