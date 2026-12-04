import React, { useState, useEffect, useCallback } from 'react';
import { normalizeNumericInput } from '../../lib/numberInput.js';
import { Scale, RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';

interface ReviewRow { warehouseId: string; warehouseNameAr: string; itemId: string; itemCode: string; itemNameAr: string; quantity: number; totalCost: number; allowance: number; suggestedUnitPrice: number | null }
interface LogRow { id: string; kind: 'writedown' | 'reversal'; testDate: string; itemCode: string; itemNameAr: string; warehouseNameAr: string; costBefore: number; nrvTotal: number; amount: number; basis: string }
interface Acc { id: string; code: string; nameAr: string; accountType: string; isPostable?: boolean; isActive?: boolean }

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Inventory at the lower of cost and net realisable value (IAS 2). The system suggests the price from the latest posted sale; the user confirms it. */
export function NrvPanel({ companyId, canAdjust }: { companyId: string; canAdjust: boolean }) {
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [log, setLog] = useState<LogRow[]>([]);
  const [lossAccounts, setLossAccounts] = useState<Acc[]>([]);
  const [allowanceAccounts, setAllowanceAccounts] = useState<Acc[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<ReviewRow | null>(null);
  const [price, setPrice] = useState('');
  const [costs, setCosts] = useState('0');
  const [basis, setBasis] = useState('');
  const [lossId, setLossId] = useState('');
  const [allowId, setAllowId] = useState('');
  const [testDate, setTestDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    try {
      const [r, l, a] = await Promise.all([
        apiFetch(`/api/inventory/nrv/review?companyId=${companyId}`),
        apiFetch(`/api/inventory/nrv?companyId=${companyId}`),
        apiFetch(`/api/inventory/nrv-accounts?companyId=${companyId}`),
      ]);
      if (r.ok) setRows((await r.json()).rows || []);
      if (l.ok) setLog((await l.json()).entries || []);
      if (a.ok) { const ab = await a.json(); setLossAccounts(ab.lossAccounts || []); setAllowanceAccounts(ab.allowanceAccounts || []); }
    } finally { setLoading(false); }
  }, [companyId]);
  useEffect(() => { void load(); }, [load]);

  const open = (r: ReviewRow) => {
    setEditing(r); setPrice(r.suggestedUnitPrice != null ? String(r.suggestedUnitPrice) : ''); setCosts('0'); setBasis(r.suggestedUnitPrice != null ? 'آخر سعر بيع مرحّل' : ''); setMsg(null);
  };
  const submit = async () => {
    if (!editing) return;
    setBusy(true); setMsg(null);
    try {
      const res = await apiFetch('/api/inventory/nrv', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        companyId, warehouseId: editing.warehouseId, itemId: editing.itemId, testDate, estSellingPrice: Number(price), estSellingCosts: Number(costs || 0), basis, lossAccountId: lossId, allowanceAccountId: allowId }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ ok: false, text: body?.message || body?.error || 'تعذر تسجيل التقييم' }); return; }
      const r = body.result;
      setMsg({ ok: true, text: r.kind === 'writedown' ? `تم تخفيض المخزون بمبلغ ${fmt(r.amount)}` : `تم رد جزء من التخفيض بمبلغ ${fmt(r.amount)} (الحد الأقصى للرد هو المخصص القائم، دون تجاوز التكلفة الأصلية)` });
      setEditing(null); await load();
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-white flex items-center gap-2"><Scale className="w-4 h-4 text-indigo-400" /> مراجعة صافي القيمة البيعية للمخزون</h3>
        <button aria-label="تحديث" onClick={() => void load()} className="p-2 rounded-lg bg-slate-900 text-slate-400 hover:text-white cursor-pointer"><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>
      <p className="text-xs text-slate-400">يُقاس المخزون بالأقل من التكلفة وصافي القيمة البيعية (سعر البيع المقدّر ناقص تكاليف البيع). السعر المقترح من آخر فاتورة مبيعات مرحّلة، ويجب أن تؤكده أنت.</p>
      {msg && (
        <div className={`p-3 rounded-xl text-xs flex items-center gap-2 ${msg.ok ? 'bg-emerald-950/40 border border-emerald-800/60 text-emerald-300' : 'bg-red-950/40 border border-red-800/60 text-red-300'}`}>
          {msg.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}<span>{msg.text}</span>
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full text-xs text-right">
          <thead className="bg-slate-900 text-slate-400"><tr><th className="p-2">الصنف</th><th className="p-2">المخزن</th><th className="p-2">الكمية</th><th className="p-2">التكلفة</th><th className="p-2">المخصص القائم</th><th className="p-2">آخر سعر بيع</th><th className="p-2"></th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-slate-400">لا توجد أصناف برصيد</td></tr>}
            {rows.map((r) => (
              <tr key={r.warehouseId + r.itemId} className="border-t border-slate-800 text-slate-200">
                <td className="p-2">{r.itemCode} - {r.itemNameAr}</td><td className="p-2">{r.warehouseNameAr}</td><td className="p-2">{fmt(r.quantity)}</td><td className="p-2">{fmt(r.totalCost)}</td><td className="p-2">{fmt(r.allowance)}</td>
                <td className="p-2">{r.suggestedUnitPrice != null ? fmt(r.suggestedUnitPrice) : '-'}</td>
                <td className="p-2">{canAdjust && <button onClick={() => open(r)} className="px-3 py-1 rounded-lg bg-indigo-600 text-white font-bold cursor-pointer">تقييم</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <div className="p-4 rounded-xl border border-slate-700 bg-slate-900 space-y-3" data-testid="nrv-form">
          <div className="text-xs font-bold text-white">{editing.itemCode} - {editing.itemNameAr} ({editing.warehouseNameAr})</div>
          {(lossAccounts.length === 0 || allowanceAccounts.length === 0) && (
            <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded-lg p-3 space-y-1" data-testid="nrv-no-account-guidance">
              <div className="font-bold">لا يوجد حساب مناسب لتسجيل التخفيض</div>
              {allowanceAccounts.length === 0 && (
                <div>حساب المخصص: أنشئ من شجرة الحسابات حساباً جديداً من نوع أصل قابل للترحيل باسم مثل "مخصص تخفيض المخزون" (حساب مقابل مستقل، ولا يصح استخدام حساب المخزون نفسه ولا النقدية ولا الذمم). ثم ارجع لهذه الشاشة.</div>
              )}
              {lossAccounts.length === 0 && (
                <div>حساب الخسارة: أنشئ حساب مصروف قابل للترحيل مثل "خسائر تخفيض المخزون" أو استخدم حساب تكلفة البضاعة المباعة.</div>
              )}
            </div>
          )}
          {(() => {
            const la = lossAccounts.find((a) => a.id === lossId);
            const related = !la || /(مخزون|بضاعة|بضائع|تكلفة|تسوية|تسويات|جرد|inventory|cogs|cost)/i.test(la.nameAr || '');
            return related ? null : (
              <p className="text-xs text-amber-300" data-testid="nrv-loss-account-note">
                الحساب المختار للخسارة ({la?.code} - {la?.nameAr}) لا يبدو مرتبطاً بالمخزون أو التكلفة. تأكد أنه مناسب (تنبيه فقط، لا يمنع التسجيل).
              </p>
            );
          })()}
          {editing.allowance > 0 && (
            <p className="text-xs text-amber-300" data-testid="nrv-reversal-cap-note">
              المخصص القائم لهذا الصنف {fmt(editing.allowance)}. إذا ارتفعت صافي القيمة البيعية فوق التكلفة، يُرد من المخصص بحد أقصى هذا المبلغ فقط، ولا يُسجَّل أي مكسب فوق التكلفة الأصلية (معيار المحاسبة الدولي 2، الفقرة 33).
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="space-y-1"><span className="text-slate-400">تاريخ التقييم</span><input type="date" value={testDate} onChange={(e) => setTestDate(e.target.value)} className="w-full p-2 rounded-lg bg-slate-950 border border-slate-700 text-white" /></label>
            <label className="space-y-1"><span className="text-slate-400">سعر البيع المقدّر للوحدة</span><input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(normalizeNumericInput(e.target.value))} placeholder="سعر البيع المقدّر" className="w-full p-2 rounded-lg bg-slate-950 border border-slate-700 text-white" /></label>
            <label className="space-y-1"><span className="text-slate-400">تكاليف البيع المقدّرة (إجمالي)</span><input type="text" inputMode="decimal" value={costs} onChange={(e) => setCosts(normalizeNumericInput(e.target.value))} className="w-full p-2 rounded-lg bg-slate-950 border border-slate-700 text-white" /></label>
            <label className="space-y-1"><span className="text-slate-400">أساس التقدير</span><input value={basis} onChange={(e) => setBasis(e.target.value)} placeholder="مثال: آخر سعر بيع مرحّل" className="w-full p-2 rounded-lg bg-slate-950 border border-slate-700 text-white" /></label>
            <label className="space-y-1"><span className="text-slate-400">حساب خسارة تخفيض المخزون (مصروف)</span>
              <select value={lossId} onChange={(e) => setLossId(e.target.value)} className="w-full p-2 rounded-lg bg-slate-950 border border-slate-700 text-white"><option value="">اختر الحساب</option>{lossAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.nameAr}</option>)}</select></label>
            <label className="space-y-1"><span className="text-slate-400">حساب مخصص تخفيض المخزون (أصل مقابل)</span>
              <select value={allowId} onChange={(e) => setAllowId(e.target.value)} className="w-full p-2 rounded-lg bg-slate-950 border border-slate-700 text-white"><option value="">اختر الحساب</option>{allowanceAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.nameAr}</option>)}</select></label>
          </div>
          <div className="flex gap-2">
            <button disabled={busy || lossAccounts.length === 0 || allowanceAccounts.length === 0} onClick={() => void submit()} className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50">تأكيد التقييم</button>
            <button onClick={() => setEditing(null)} className="px-4 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer">إلغاء</button>
          </div>
        </div>
      )}
      <div className="text-xs font-bold text-white">سجل التقييمات</div>
      <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full text-xs text-right">
          <thead className="bg-slate-900 text-slate-400"><tr><th className="p-2">التاريخ</th><th className="p-2">الصنف</th><th className="p-2">النوع</th><th className="p-2">التكلفة</th><th className="p-2">صافي القيمة البيعية</th><th className="p-2">المبلغ</th><th className="p-2">الأساس</th></tr></thead>
          <tbody>
            {log.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-slate-400">لا توجد تقييمات بعد</td></tr>}
            {log.map((l) => (<tr key={l.id} className="border-t border-slate-800 text-slate-200"><td className="p-2">{l.testDate}</td><td className="p-2">{l.itemCode} - {l.itemNameAr}</td><td className="p-2">{l.kind === 'writedown' ? 'تخفيض' : 'رد تخفيض'}</td><td className="p-2">{fmt(l.costBefore)}</td><td className="p-2">{fmt(l.nrvTotal)}</td><td className="p-2">{fmt(l.amount)}</td><td className="p-2">{l.basis}</td></tr>))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
