export interface CustodyRequestFields {
  employeeUserId: string;
  registerId: string;
  amount: string;
  purpose: string;
}

/** Arabic validation for the custody request form (replaces the browser's English "Please fill out this field"). */
export function validateCustodyRequest(f: CustodyRequestFields): string | null {
  if (!f.employeeUserId) return 'اختر الموظف المستلم للعهدة';
  if (!f.registerId) return 'اختر الصندوق / الخزينة التي ستصرف منها العهدة';
  const amount = Number(f.amount);
  if (!f.amount || !Number.isFinite(amount) || !(amount > 0)) return 'أدخل مبلغ العهدة (أكبر من صفر)';
  if (f.purpose.trim().length < 3) return 'اكتب الغرض من العهدة (3 أحرف على الأقل)';
  return null;
}
