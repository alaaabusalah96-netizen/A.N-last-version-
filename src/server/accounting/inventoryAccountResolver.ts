/**
 * ONE place that says which account holds stock value: the company's own settings.
 * The published mapping version is never consulted here - goods receipts, manual receipts, issues,
 * adjustments, sales cost of goods and valuation must all land on the same account as the invoice,
 * and a published version read at posting time is exactly how the 2100 defect produced split entries.
 */
export async function resolveInventoryAccountId(
  _companyId: string,
  settingsInventoryAccountId: string | null | undefined
): Promise<string | null> {
  const s = (settingsInventoryAccountId || '').trim();
  return s !== '' ? s : null;
}
