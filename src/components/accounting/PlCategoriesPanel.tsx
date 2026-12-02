import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiClient.js';

interface Row { accountId: string; code: string; nameAr: string; accountType: string; category: string | null }
const LABELS: Record<string, string> = { operating: 'تشغيلي', investing: 'استثماري', financing: 'تمويلي', income_taxes: 'ضرائب دخل' };

/** Lets an authorised user classify income and expense accounts into the profit or loss categories. Nothing is preset; the choice changes presentation only. */
export function PlCategoriesPanel({ companyId, canEdit, onChanged }: { companyId: string; canEdit: boolean; onChanged: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = async () => {
    try {
      const res = await apiFetch(`/api/accounting/pl-categories?companyId=${companyId}`);
      const d = await res.json();
      setRows(d.accounts || []);
    } catch { setErr('تعذر تحميل تصنيف الحسابات'); }
  };
  useEffect(() => { void load(); }, [companyId]);
  const save = async (accountId: string, category: string) => {
    setMsg(''); setErr('');
    const res = await apiFetch(`/api/accounting/accounts/${accountId}/pl-category`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId, category: category || null }) });
    if (res.ok) { setMsg('تم حفظ التصنيف'); await load(); onChanged(); }
    else { const d = await res.json().catch(() => ({})); setErr(d.error?.message || d.message || 'تعذر حفظ التصنيف'); }
  };
  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col gap-2" data-testid="pl-categories">
      <div className="text-slate-200 font-bold">تصنيف حسابات الإيرادات والمصروفات في قائمة الدخل (التصنيف يغيّر العرض فقط ولا يغيّر أي رصيد)</div>
      {msg && <div className="text-emerald-400 text-sm" data-testid="pl-msg">{msg}</div>}
      {err && <div className="text-rose-400 text-sm" data-testid="pl-err">{err}</div>}
      <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الحساب</th><th>النوع</th><th>التصنيف</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={3} className="py-3 text-center text-slate-400">لا توجد حسابات إيرادات أو مصروفات</td></tr>}
          {rows.map((r) => (
            <tr key={r.accountId} className="border-t border-slate-800 text-slate-200">
              <td>{r.code} {r.nameAr}</td>
              <td>{r.accountType === 'revenue' ? 'إيراد' : 'مصروف'}</td>
              <td>{canEdit ? (
                <select aria-label={`تصنيف الحساب ${r.code}`} value={r.category || ''} onChange={(e) => void save(r.accountId, e.target.value)} className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200">
                  <option value="">غير مصنف (يظهر ضمن التشغيلي)</option>
                  {Object.entries(LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>) : (r.category ? LABELS[r.category] : 'غير مصنف')}</td>
            </tr>))}
        </tbody></table>
    </div>
  );
}
