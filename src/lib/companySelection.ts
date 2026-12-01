// Company selection for company-scoped screens.
// The selected company must survive a remount and must never be guessed: when nothing is stored the
// screen starts unselected and write actions stay disabled until the user picks a company explicitly.
export const SALES_COMPANY_STORAGE_KEY = 'an.sales.selectedCompanyId';

export interface CompanyLike { id: string }

export function resolveCompanySelection(companies: CompanyLike[], storedId?: string | null): string {
  if (!storedId) return '';
  const found = (companies || []).find((c) => c && c.id === storedId);
  return found ? found.id : '';
}

export function isCompanyConfirmed(companies: CompanyLike[], selectedId?: string | null): boolean {
  if (!selectedId) return false;
  return (companies || []).some((c) => c && c.id === selectedId);
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function readStoredCompanyId(storage?: StorageLike | null, key: string = SALES_COMPANY_STORAGE_KEY): string {
  const s = storage ?? (typeof window !== 'undefined' ? (window as any).localStorage : null);
  if (!s) return '';
  try {
    const v = s.getItem(key);
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

export function writeStoredCompanyId(id: string, storage?: StorageLike | null, key: string = SALES_COMPANY_STORAGE_KEY): void {
  const s = storage ?? (typeof window !== 'undefined' ? (window as any).localStorage : null);
  if (!s) return;
  try {
    s.setItem(key, id || '');
  } catch {
    // storage can be unavailable (private mode, quota); selection then lives for the session only
  }
}
