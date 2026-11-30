import React, { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';

interface Row { accountId: string; accountCode: string; accountNameAr: string; amount: string }
interface Section { rows: Row[]; total: string }

const SECTIONS: Array<{ key: 'operating' | 'investing' | 'financing'; label: string }> = [
  { key: 'operating', label: 'الأنشطة التشغيلية' },
  { key: 'investing', label: 'الأنشطة الاستثمارية' },
  { key: 'financing', label: 'الأنشطة التمويلية' },
];

export function CashFlowPanel({ companyId }: { companyId: string }) {
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<any>(null);

  const load = async () => {
    if (!fromDate || !toDate) { setError('حدد تاريخ البداية وتاريخ النهاية'); return; }
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ companyId, fromDate, toDate });
      const res = await apiFetch(`/api/accounting/reports/cash-flow?${q.toString()}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || body?.error || 'فشل تحميل قائمة التدفقات النقدية');
      setReport(body.report);
    } catch (e: any) {
      setReport(null);
      setError(e?.message || 'فشل تحميل قائمة التدفقات النقدية');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="cash-flow-panel">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">من تاريخ</label>
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} data-testid="cf-from" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none" />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">إلى تاريخ</label>
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} data-testid="cf-to" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none" />
        </div>
        <button onClick={load} disabled={loading} data-testid="cf-load" className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold cursor-pointer">
          {loading ? 'جاري التحميل...' : 'عرض القائمة'}
        </button>
      </div>
      {error && (
        <div className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center gap-2" data-testid="cf-error">
          <AlertCircle className="w-4 h-4" />
          <span>{error}</span>
        </div>
      )}
      {report && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden" data-testid="cf-report">
          <div className="px-4 py-3 border-b border-slate-800 text-xs text-slate-300 flex flex-wrap gap-4">
            <span>النقدية أول الفترة: <b className="font-mono text-white" data-testid="cf-opening">{report.openingCash}</b></span>
            <span>صافي التغير: <b className="font-mono text-white" data-testid="cf-net">{report.netChange}</b></span>
            <span>النقدية آخر الفترة: <b className="font-mono text-cyan-300" data-testid="cf-closing">{report.closingCash}</b></span>
          </div>
          <table className="w-full text-right text-xs">
            <tbody className="divide-y divide-slate-800/60">
              {SECTIONS.map(({ key, label }) => {
                const sec: Section = report[key];
                return (
                  <React.Fragment key={key}>
                    <tr className="bg-slate-950/60">
                      <td className="py-2 px-4 font-bold text-white" colSpan={2}>{label}</td>
                      <td className="py-2 px-4 font-mono font-bold text-white" data-testid={`cf-total-${key}`}>{sec.total}</td>
                    </tr>
                    {sec.rows.length === 0 ? (
                      <tr><td colSpan={3} className="py-2 px-4 text-slate-500">لا توجد حركات</td></tr>
                    ) : (
                      sec.rows.map((r) => (
                        <tr key={r.accountId}>
                          <td className="py-2 px-4 font-mono text-slate-400">{r.accountCode}</td>
                          <td className="py-2 px-4">{r.accountNameAr}</td>
                          <td className="py-2 px-4 font-mono">{r.amount}</td>
                        </tr>
                      ))
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <p className="px-4 py-2 text-[11px] text-slate-500">
            الطريقة المباشرة. التصنيف حسب الحساب المقابل للنقدية: حقوق الملكية والقروض تمويلية، الأصول الثابتة استثمارية، والباقي تشغيلي.
          </p>
        </div>
      )}
    </div>
  );
}
