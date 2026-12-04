import React, { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { docNo } from '../../lib/docNo.js';

interface Props {
  companyId: string;
  customers: Array<{ id: string; code: string; nameAr: string }>;
}

const TYPE_LABELS: Record<string, string> = {
  invoice: 'فاتورة',
  collection: 'تحصيل',
  return: 'مرتجع',
  adjustment_increase: 'إشعار إضافة',
  adjustment_decrease: 'إشعار خصم',
};

export function CustomerStatementPanel({ companyId, customers }: Props) {
  const [customerId, setCustomerId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statement, setStatement] = useState<any>(null);

  const load = async () => {
    if (!customerId) { setError('اختر العميل أولاً'); return; }
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ companyId });
      if (from) q.set('from', from);
      if (to) q.set('to', to);
      const res = await apiFetch(`/api/sales/customers/${customerId}/statement?${q.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || data?.error || 'تعذر تحميل كشف الحساب');
      setStatement(data.statement);
    } catch (e: any) {
      setStatement(null);
      setError(e?.message || 'تعذر تحميل كشف الحساب');
    } finally {
      setLoading(false);
    }
  };

  const f = (n: number) => (n || 0).toFixed(2);

  return (
    <div className="flex flex-col gap-4" data-testid="customer-statement-panel">
      <div className="flex flex-wrap items-end gap-3 bg-slate-900/90 border border-slate-800 rounded-2xl p-4">
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">العميل</label>
          <select
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            data-testid="stmt-customer"
            className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none cursor-pointer"
          >
            <option value="">-- اختر العميل --</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.nameAr} ({c.code})</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">من تاريخ</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none" />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1">إلى تاريخ</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none" />
        </div>
        <button
          onClick={load}
          disabled={loading}
          data-testid="stmt-load"
          className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold cursor-pointer"
        >
          {loading ? 'جاري التحميل...' : 'عرض الكشف'}
        </button>
      </div>
      {error && (
        <div className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center gap-2" data-testid="stmt-error">
          <AlertCircle className="w-4 h-4" />
          <span>{error}</span>
        </div>
      )}
      {statement && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
          <div className="px-4 py-3 border-b border-slate-800 text-xs text-slate-300 flex flex-wrap gap-4">
            <span className="font-bold text-white">{statement.customerNameAr} ({statement.customerCode})</span>
            <span>الرصيد الافتتاحي: <b className="font-mono text-white" data-testid="stmt-opening">{f(statement.openingBalance)}</b></span>
            <span>إجمالي المدين: <b className="font-mono text-white">{f(statement.totalDebit)}</b></span>
            <span>إجمالي الدائن: <b className="font-mono text-white">{f(statement.totalCredit)}</b></span>
            <span>الرصيد الختامي: <b className="font-mono text-cyan-300" data-testid="stmt-closing">{f(statement.closingBalance)}</b></span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-950/80 text-slate-400">
                <tr>
                  <th className="py-3 px-4">التاريخ</th>
                  <th className="py-3 px-4">النوع</th>
                  <th className="py-3 px-4">رقم المستند</th>
                  <th className="py-3 px-4">مدين</th>
                  <th className="py-3 px-4">دائن</th>
                  <th className="py-3 px-4">الرصيد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {statement.lines.length === 0 ? (
                  <tr><td colSpan={6} className="py-8 text-center text-slate-400">لا توجد حركات في الفترة المحددة</td></tr>
                ) : (
                  statement.lines.map((l: any, i: number) => (
                    <tr key={i} data-testid="stmt-row">
                      <td className="py-3 px-4 font-mono">{l.date}</td>
                      <td className="py-3 px-4">{TYPE_LABELS[l.type] || l.type}</td>
                      <td className="py-3 px-4 font-mono">{docNo(l.docNo)}</td>
                      <td className="py-3 px-4 font-mono">{l.debit ? f(l.debit) : ''}</td>
                      <td className="py-3 px-4 font-mono">{l.credit ? f(l.credit) : ''}</td>
                      <td className="py-3 px-4 font-mono font-bold">{f(l.balance)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
