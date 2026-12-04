import React, { useCallback, useEffect, useState } from 'react';
import { parseNumericInput } from '../../lib/numberInput.js';
import { AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';

interface DocLine { itemId: string; qty: number; unitPrice: number; discountRate: number; taxRate: number }
interface Doc { id: string; docNo: string; customerName: string | null; docDate: string; validUntil: string | null; status: string; totalAmount: number; invoiceId: string | null; customerId?: string; memo?: string | null; updatedAt?: string; lines?: DocLine[] }
interface Props {
  companyId: string;
  docType: 'quotation' | 'order';
  customers: Array<{ id: string; code: string; nameAr: string; isActive?: boolean }>;
  items: Array<{ id: string; code: string; nameAr: string }>;
  canWrite: boolean;
  onInvoiceCreated?: () => void;
}

const STATUS_AR: Record<string, string> = {
  draft: 'مسودة', converted: 'تم التحويل لأمر بيع', rejected: 'مرفوض', open: 'مفتوح', invoiced: 'تم إنشاء فاتورة', cancelled: 'ملغى',
};
const emptyLine = (): DocLine => ({ itemId: '', qty: 1, unitPrice: 0, discountRate: 0, taxRate: 0 });

export function SalesDocumentsPanel({ companyId, docType, customers, items, canWrite, onInvoiceCreated }: Props) {
  const path = docType === 'quotation' ? 'quotations' : 'orders';
  const label = docType === 'quotation' ? 'عرض سعر' : 'أمر بيع';
  const [docs, setDocs] = useState<Doc[]>([]);
  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<DocLine[]>([emptyLine()]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    if (!companyId) return;
    const res = await apiFetch(`/api/sales/${path}?companyId=${companyId}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { setError(body?.message || `تعذر تحميل ${label}`); return; }
    setDocs(body.documents || []);
  }, [companyId, path, label]);

  useEffect(() => { load(); }, [load]);

  const send = async (url: string, payload: any, fallback: string, okMsg: string, method: 'POST' | 'PUT' = 'POST') => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const res = await apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId, ...payload }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || body?.error || fallback);
      setNotice(okMsg);
      await load();
      return true;
    } catch (e: any) {
      setError(e?.message || fallback);
      return false;
    } finally { setBusy(false); }
  };

  const save = async () => {
    if (!customerId) { setError('اختر العميل'); return; }
    if (lines.some((l) => !l.itemId)) { setError('اختر الصنف لكل بند'); return; }
    const ok = editingId
      ? await send(`/api/sales/${path}/${editingId}`, { customerId, validUntil: validUntil || undefined, memo: memo || undefined, lines, expectedUpdatedAt: editingVersion }, `تعذر تعديل ${label}`, `تم تعديل ${label} بنجاح`, 'PUT')
      : await send(`/api/sales/${path}`, { customerId, validUntil: validUntil || undefined, memo: memo || undefined, lines }, `تعذر حفظ ${label}`, `تم حفظ ${label} بنجاح`);
    if (ok) { setOpen(false); setEditingId(null); setEditingVersion(undefined); setCustomerId(''); setValidUntil(''); setMemo(''); setLines([emptyLine()]); }
  };

  const startEdit = (d: Doc) => {
    setEditingId(d.id); setEditingVersion(d.updatedAt); setCustomerId(d.customerId || ''); setValidUntil(d.validUntil || ''); setMemo(d.memo || '');
    setLines(d.lines && d.lines.length > 0 ? d.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, discountRate: l.discountRate, taxRate: l.taxRate })) : [emptyLine()]);
    setError(null); setNotice(null); setOpen(true);
  };

  const setLine = (i: number, patch: Partial<DocLine>) => setLines(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const numInput = 'w-20 px-2 py-1.5 bg-slate-950 border border-slate-800 rounded text-xs text-white font-mono';

  return (
    <div className="flex flex-col gap-4" data-testid={`sales-docs-${docType}`}>
      {canWrite && !open && (
        <div>
          <button onClick={() => setOpen(true)} data-testid={`new-${docType}`} className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl text-xs font-bold cursor-pointer">{label} جديد</button>
        </div>
      )}
      {open && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col gap-3">
          <div className="flex flex-wrap gap-3">
            <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} data-testid="doc-customer" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white">
              <option value="">-- اختر العميل --</option>
              {customers.filter((c) => c.isActive !== false).map((c) => <option key={c.id} value={c.id}>{c.nameAr} ({c.code})</option>)}
            </select>
            <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} title="صالح حتى" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white" />
            <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="ملاحظات" className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white" />
          </div>
          {lines.map((l, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2" data-testid="doc-line">
              <select value={l.itemId} onChange={(e) => setLine(i, { itemId: e.target.value })} data-testid="doc-line-item" className="px-2 py-1.5 bg-slate-950 border border-slate-800 rounded text-xs text-white">
                <option value="">-- اختر الصنف --</option>
                {items.map((it) => <option key={it.id} value={it.id}>{it.nameAr} ({it.code})</option>)}
              </select>
              <input type="text" inputMode="decimal" value={l.qty} onChange={(e) => { const v = parseNumericInput(e.target.value); if (v === null) return; setLine(i, { qty: v }); }} aria-label="الكمية" className={numInput} />
              <input type="text" inputMode="decimal" value={l.unitPrice} onChange={(e) => { const v = parseNumericInput(e.target.value); if (v === null) return; setLine(i, { unitPrice: v }); }} aria-label="السعر" className={numInput} />
              <input type="text" inputMode="decimal" value={l.discountRate} onChange={(e) => { const v = parseNumericInput(e.target.value); if (v === null) return; setLine(i, { discountRate: v }); }} aria-label="نسبة الخصم %" className={numInput} />
              <input type="text" inputMode="decimal" value={l.taxRate} onChange={(e) => { const v = parseNumericInput(e.target.value); if (v === null) return; setLine(i, { taxRate: v }); }} aria-label="نسبة الضريبة %" className={numInput} />
              {lines.length > 1 && <button onClick={() => setLines(lines.filter((_, idx) => idx !== i))} className="text-rose-300 text-xs cursor-pointer">حذف البند</button>}
            </div>
          ))}
          <div className="flex gap-2">
            <button onClick={() => setLines([...lines, emptyLine()])} className="px-3 py-1.5 bg-slate-800 text-white rounded-lg text-xs cursor-pointer">إضافة بند</button>
            <button onClick={save} disabled={busy} data-testid="doc-save" className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold cursor-pointer">{editingId ? `حفظ تعديل ${label}` : `حفظ ${label}`}</button>
            <button onClick={() => { setOpen(false); setEditingId(null); }} className="px-3 py-1.5 text-slate-300 text-xs cursor-pointer">إلغاء</button>
          </div>
        </div>
      )}
      {error && <div className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl text-xs flex items-center gap-2" data-testid="doc-error"><AlertCircle className="w-4 h-4" /><span>{error}</span></div>}
      {notice && <div className="px-3 py-2 bg-emerald-950/60 border border-emerald-800 text-emerald-200 rounded-xl text-xs" data-testid="doc-notice">{notice}</div>}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-950/80 text-slate-400"><tr><th className="py-3 px-4">الرقم</th><th className="py-3 px-4">العميل</th><th className="py-3 px-4">التاريخ</th><th className="py-3 px-4">الإجمالى</th><th className="py-3 px-4">الحالة</th><th className="py-3 px-4">الإجراءات</th></tr></thead>
          <tbody className="divide-y divide-slate-800/60">
            {docs.length === 0 ? (
              <tr><td colSpan={6} className="py-8 text-center text-slate-400">لا توجد مستندات بعد</td></tr>
            ) : docs.map((d) => (
              <tr key={d.id} data-testid="doc-row">
                <td className="py-3 px-4 font-mono">{d.docNo}</td>
                <td className="py-3 px-4">{d.customerName || '—'}</td>
                <td className="py-3 px-4 font-mono">{d.docDate}</td>
                <td className="py-3 px-4 font-mono">{d.totalAmount.toFixed(2)}</td>
                <td className="py-3 px-4">{STATUS_AR[d.status] || d.status}</td>
                <td className="py-3 px-4 flex gap-3">
                  {canWrite && ((docType === 'quotation' && d.status === 'draft') || (docType === 'order' && d.status === 'open')) && (
                    <button disabled={busy} onClick={() => startEdit(d)} data-testid="doc-edit" className="text-amber-300 hover:underline cursor-pointer">تعديل</button>
                  )}
                  {canWrite && docType === 'quotation' && d.status === 'draft' && (<>
                    <button disabled={busy} onClick={() => send(`/api/sales/quotations/${d.id}/convert`, {}, 'تعذر التحويل', 'تم تحويل عرض السعر إلى أمر بيع')} className="text-cyan-300 hover:underline cursor-pointer">تحويل لأمر بيع</button>
                    <button disabled={busy} onClick={() => send(`/api/sales/quotations/${d.id}/reject`, {}, 'تعذر الرفض', 'تم رفض عرض السعر')} className="text-rose-300 hover:underline cursor-pointer">رفض</button>
                  </>)}
                  {canWrite && docType === 'order' && d.status === 'open' && (<>
                    <button disabled={busy} onClick={async () => { if (await send(`/api/sales/orders/${d.id}/invoice`, {}, 'تعذر إنشاء الفاتورة', 'تم إنشاء مسودة فاتورة من أمر البيع')) onInvoiceCreated?.(); }} className="text-cyan-300 hover:underline cursor-pointer">إنشاء فاتورة</button>
                    <button disabled={busy} onClick={() => send(`/api/sales/orders/${d.id}/cancel`, {}, 'تعذر الإلغاء', 'تم إلغاء أمر البيع')} className="text-rose-300 hover:underline cursor-pointer">إلغاء</button>
                  </>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
