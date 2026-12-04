import React, { useCallback, useEffect, useState } from 'react';
import { normalizeNumericInput } from '../../lib/numberInput.js';
import { AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';

interface TaxCodeRow { id: string; code: string; nameAr: string; rate: number; isActive: boolean }

export function TaxCodesPanel({ companyId, canWrite, onChanged }: { companyId: string; canWrite: boolean; onChanged?: () => void }) {
  const [rows, setRows] = useState<TaxCodeRow[]>([]);
  const [code, setCode] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [rate, setRate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!companyId) return;
    const res = await apiFetch(`/api/sales/tax-codes?companyId=${companyId}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setError(body?.message || 'تعذر تحميل رموز الضريبة'); return; }
    setRows(body.taxCodes || []);
  }, [companyId]);

  useEffect(() => { load(); }, [load]);

  const call = async (url: string, method: string, payload: any, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || body?.error || fallback);
      await load();
      onChanged?.();
      return true;
    } catch (e: any) {
      setError(e?.message || fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const n = Number(rate);
    if (!code.trim() || !nameAr.trim() || rate === '' || !Number.isFinite(n)) { setError('أدخل الرمز والاسم والنسبة'); return; }
    const ok = await call('/api/sales/tax-codes', 'POST', { companyId, code, nameAr, rate: n }, 'تعذر إضافة رمز الضريبة');
    if (ok) { setCode(''); setNameAr(''); setRate(''); }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="tax-codes-panel">
      {canWrite && (
        <div className="flex flex-wrap items-end gap-3 bg-slate-900/90 border border-slate-800 rounded-2xl p-4">
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="الرمز (VAT14)" data-testid="tax-code-code" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono" />
          <input value={nameAr} onChange={(e) => setNameAr(e.target.value)} placeholder="الاسم" data-testid="tax-code-name" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white" />
          <input type="text" inputMode="decimal" value={rate} onChange={(e) => setRate(normalizeNumericInput(e.target.value))} placeholder="النسبة %" data-testid="tax-code-rate" className="w-24 px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono" />
          <button onClick={add} disabled={busy} data-testid="tax-code-add" className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold cursor-pointer">إضافة رمز ضريبة</button>
        </div>
      )}
      {error && (
        <div className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center gap-2" data-testid="tax-code-error">
          <AlertCircle className="w-4 h-4" /><span>{error}</span>
        </div>
      )}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-950/80 text-slate-400"><tr><th className="py-3 px-4">الرمز</th><th className="py-3 px-4">الاسم</th><th className="py-3 px-4">النسبة %</th><th className="py-3 px-4">الحالة</th><th className="py-3 px-4"></th></tr></thead>
          <tbody className="divide-y divide-slate-800/60">
            {rows.length === 0 ? (
              <tr><td colSpan={5} className="py-8 text-center text-slate-400">لا توجد رموز ضريبة بعد</td></tr>
            ) : rows.map((r) => (
              <tr key={r.id} data-testid="tax-code-row">
                <td className="py-3 px-4 font-mono">{r.code}</td>
                <td className="py-3 px-4">{r.nameAr}</td>
                <td className="py-3 px-4 font-mono">{r.rate.toFixed(2)}</td>
                <td className="py-3 px-4">{r.isActive ? 'مفعل' : 'موقوف'}</td>
                <td className="py-3 px-4">
                  {canWrite && (
                    <button disabled={busy} onClick={() => call(`/api/sales/tax-codes/${r.id}/active`, 'PUT', { companyId, isActive: !r.isActive }, 'تعذر تغيير الحالة')} className="text-cyan-300 hover:underline cursor-pointer">
                      {r.isActive ? 'إيقاف' : 'تفعيل'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
