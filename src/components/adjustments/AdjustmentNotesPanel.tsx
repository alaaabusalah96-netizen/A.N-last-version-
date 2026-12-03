import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Check, X, AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { docNo } from '../../lib/docNo.js';
import { getLocalTodayDateString } from '../../lib/calendarDate.js';
import { ModalError } from '../cash/ModalError.js';

/**
 * Invoice adjustment notes for one side of the ledger.
 * Egyptian e-invoice naming is the reverse of the English one: an increase is "إشعار إضافة"
 * and a decrease is "إشعار خصم"; both are issued by the seller, so the screen shows the Arabic
 * name by direction and never the English debit/credit words.
 */
export interface AdjustmentInvoiceOption {
  id: string;
  label: string;
}

interface Props {
  companyId: string;
  partyType: 'customer' | 'supplier';
  /** '/api/sales' for customer notes, '/api/purchasing' for supplier notes. */
  apiBase: string;
  canWrite: boolean;
  canPost: boolean;
  invoices: AdjustmentInvoiceOption[];
}

const STATUS_AR: Record<string, string> = { draft: 'مسودة', posted: 'مرحّل بالـ GL', cancelled: 'ملغى' };
const DIRECTION_AR: Record<string, string> = { increase: 'إشعار إضافة (زيادة)', decrease: 'إشعار خصم (تخفيض)' };

const money = (v: any) => Number(v || 0).toFixed(2);

export function AdjustmentNotesPanel({ companyId, partyType, apiBase, canWrite, canPost, invoices }: Props) {
  const [notes, setNotes] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [modalErr, setModalErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [direction, setDirection] = useState<'increase' | 'decrease'>('decrease');
  const [netAmount, setNetAmount] = useState('');
  const [taxAmount, setTaxAmount] = useState('');
  const [noteDate, setNoteDate] = useState(() => getLocalTodayDateString());
  const [reason, setReason] = useState('');

  const invoiceLabel = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of invoices) m.set(i.id, i.label);
    return m;
  }, [invoices]);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      const res = await apiFetch(`${apiBase}/adjustment-notes?companyId=${encodeURIComponent(companyId)}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok) setNotes(data.notes || []);
      else setErr(data?.error || data?.message || 'تعذر تحميل إشعارات التسوية');
    } catch (e: any) {
      setErr(e.message || 'تعذر تحميل إشعارات التسوية');
    }
  }, [apiBase, companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  const resetForm = () => {
    setInvoiceId('');
    setDirection('decrease');
    setNetAmount('');
    setTaxAmount('');
    setNoteDate(getLocalTodayDateString());
    setReason('');
    setModalErr(null);
  };

  const submit = async () => {
    setModalErr(null);
    if (!invoiceId) return setModalErr('اختر الفاتورة الأصلية');
    if (!reason.trim()) return setModalErr('سبب الإشعار مطلوب');
    if (!(Number(netAmount) >= 0) || !(Number(netAmount) + Number(taxAmount || 0) > 0)) {
      return setModalErr('قيمة الإشعار يجب أن تكون أكبر من صفر');
    }
    setBusy(true);
    try {
      const res = await apiFetch(`${apiBase}/adjustment-notes`, {
        method: 'POST',
        body: JSON.stringify({
          companyId,
          direction,
          invoiceId,
          netAmount: Number(netAmount || 0),
          taxAmount: Number(taxAmount || 0),
          reason,
          noteDate,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || data?.message || 'فشل إنشاء الإشعار');
      setOk('تم حفظ الإشعار كمسودة');
      setShowModal(false);
      resetForm();
      await load();
    } catch (e: any) {
      setModalErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const act = async (id: string, kind: 'post' | 'delete') => {
    setErr(null);
    setBusy(true);
    try {
      const res =
        kind === 'post'
          ? await apiFetch(`${apiBase}/adjustment-notes/${id}/post`, {
              method: 'POST',
              body: JSON.stringify({ companyId }),
            })
          : await apiFetch(`${apiBase}/adjustment-notes/${id}?companyId=${encodeURIComponent(companyId)}`, {
              method: 'DELETE',
            });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || data?.message || 'فشلت العملية');
      setOk(kind === 'post' ? 'تم ترحيل الإشعار وإنشاء قيد اليومية' : 'تم حذف المسودة');
      await load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const invoiceColumn = partyType === 'customer' ? 'فاتورة المبيعات' : 'فاتورة المورد';

  return (
    <div className="space-y-3" data-testid="adjustment-notes-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-slate-400">
          إشعار الإضافة يزيد قيمة الفاتورة، وإشعار الخصم يقللها. لا يتحرك المخزون من الإشعار؛ التعديل القيمي فقط.
        </p>
        {canWrite && (
          <button
            onClick={() => {
              resetForm();
              setShowModal(true);
            }}
            className="px-3.5 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>إشعار تسوية جديد</span>
          </button>
        )}
      </div>

      {err && (
        <div className="flex items-center gap-2 p-3 bg-rose-950/60 border border-rose-800/80 rounded-xl text-rose-300 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span className="flex-1">{err}</span>
          <button onClick={() => setErr(null)}><X className="w-4 h-4" /></button>
        </div>
      )}
      {ok && (
        <div className="flex items-center gap-2 p-3 bg-emerald-950/60 border border-emerald-800/80 rounded-xl text-emerald-300 text-xs">
          <Check className="w-4 h-4 shrink-0" />
          <span className="flex-1">{ok}</span>
          <button onClick={() => setOk(null)}><X className="w-4 h-4" /></button>
        </div>
      )}

      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                <th className="py-3.5 px-4">رقم الإشعار</th>
                <th className="py-3.5 px-4">النوع</th>
                <th className="py-3.5 px-4">{invoiceColumn}</th>
                <th className="py-3.5 px-4 text-center">التاريخ</th>
                <th className="py-3.5 px-4 text-center">قبل الضريبة</th>
                <th className="py-3.5 px-4 text-center">الضريبة</th>
                <th className="py-3.5 px-4 text-center">الإجمالي</th>
                <th className="py-3.5 px-4 text-center">الحالة</th>
                <th className="py-3.5 px-4 text-center">قيد اليومية</th>
                <th className="py-3.5 px-4 text-left">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-slate-200">
              {notes.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-400">
                    لا توجد إشعارات تسوية حتى الآن.
                  </td>
                </tr>
              ) : (
                notes.map((n) => {
                  const invId = partyType === 'customer' ? n.salesInvoiceId : n.supplierInvoiceId;
                  return (
                    <tr key={n.id} className="hover:bg-slate-800/30">
                      <td className="py-3.5 px-4 font-mono font-bold text-white">{docNo(n.noteNo, 'مسودة')}</td>
                      <td className="py-3.5 px-4">
                        <span
                          className={
                            n.direction === 'increase'
                              ? 'px-2 py-0.5 rounded-lg bg-emerald-950/60 text-emerald-300 border border-emerald-800/60'
                              : 'px-2 py-0.5 rounded-lg bg-amber-950/60 text-amber-300 border border-amber-800/60'
                          }
                        >
                          {DIRECTION_AR[n.direction] || n.direction}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-blue-400">
                        {invoiceLabel.get(invId) || invId?.slice(0, 8) || '—'}
                      </td>
                      <td className="py-3.5 px-4 text-center font-mono">{n.noteDate}</td>
                      <td className="py-3.5 px-4 text-center font-mono">{money(n.netAmount)}</td>
                      <td className="py-3.5 px-4 text-center font-mono">{money(n.taxAmount)}</td>
                      <td className="py-3.5 px-4 text-center font-mono font-bold">{money(n.totalAmount)}</td>
                      <td className="py-3.5 px-4 text-center">{STATUS_AR[n.status] || n.status}</td>
                      <td className="py-3.5 px-4 text-center font-mono text-cyan-300">
                        {n.journalEntryId ? n.journalEntryId.slice(0, 8) : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-left">
                        <div className="flex items-center justify-end gap-2">
                          {n.status === 'draft' && canPost && (
                            <button
                              disabled={busy}
                              onClick={() => void act(n.id, 'post')}
                              className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                            >
                              ترحيل للـ GL
                            </button>
                          )}
                          {n.status === 'draft' && canWrite && (
                            <button
                              disabled={busy}
                              onClick={() => void act(n.id, 'delete')}
                              className="px-2.5 py-1 bg-rose-950/60 text-rose-300 border border-rose-800/60 rounded-lg text-[11px] font-bold cursor-pointer"
                            >
                              حذف
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" role="dialog">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">
                إشعار تسوية جديد {partyType === 'customer' ? '(عميل)' : '(مورد)'}
              </h3>
              <button onClick={() => setShowModal(false)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <ModalError message={modalErr} />
            <div className="grid grid-cols-2 gap-3">
              <select
                aria-label={invoiceColumn}
                value={invoiceId}
                onChange={(e) => setInvoiceId(e.target.value)}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white col-span-2"
              >
                <option value="">اختر الفاتورة الأصلية المرحّلة</option>
                {invoices.map((i) => (
                  <option key={i.id} value={i.id}>{i.label}</option>
                ))}
              </select>
              <select
                aria-label="نوع الإشعار"
                value={direction}
                onChange={(e) => setDirection(e.target.value as 'increase' | 'decrease')}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              >
                <option value="increase">إشعار إضافة (زيادة القيمة)</option>
                <option value="decrease">إشعار خصم (تخفيض القيمة)</option>
              </select>
              <input
                type="date"
                aria-label="تاريخ الإشعار"
                value={noteDate}
                onChange={(e) => setNoteDate(e.target.value)}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              />
              <input
                aria-label="القيمة قبل الضريبة"
                type="number"
                min="0"
                step="any"
                placeholder="القيمة قبل الضريبة"
                value={netAmount}
                onChange={(e) => setNetAmount(e.target.value)}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono"
              />
              <input
                aria-label="قيمة الضريبة"
                type="number"
                min="0"
                step="any"
                placeholder="قيمة الضريبة (0 لو غير خاضع)"
                value={taxAmount}
                onChange={(e) => setTaxAmount(e.target.value)}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono"
              />
              <input
                aria-label="سبب الإشعار"
                placeholder="سبب الإشعار (مطلوب)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white col-span-2"
              />
            </div>
            <div className="text-[11px] text-slate-400">
              الإجمالي: <span className="font-mono text-white">{money(Number(netAmount || 0) + Number(taxAmount || 0))}</span>
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowModal(false)} className="px-3 py-2 text-slate-300 text-xs cursor-pointer">
                إلغاء
              </button>
              <button
                disabled={busy}
                onClick={() => void submit()}
                className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                حفظ كمسودة
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
