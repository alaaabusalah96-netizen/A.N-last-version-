import { defaultGlMappingService } from './glMappingService.js';

/**
 * ONE place that says which account holds stock value. The published goods-receipt mapping
 * (accounting.grn_mapping) wins when it has an inventory account, otherwise the company settings.
 * Goods receipts, manual receipts, issues, adjustments, sales cost of goods and valuation all read it here,
 * so the same stock event never lands on different accounts.
 */
export async function resolveInventoryAccountId(
  companyId: string,
  settingsInventoryAccountId: string | null | undefined
): Promise<string | null> {
  try {
    const resolved = await defaultGlMappingService.resolve(companyId, 'accounting.grn_mapping');
    const fromMapping = (resolved.accounts.inventory_account_id || '').trim();
    if (fromMapping !== '') return fromMapping;
  } catch {
    // no published mapping: fall back to the company settings
  }
  const s = (settingsInventoryAccountId || '').trim();
  return s !== '' ? s : null;
}
