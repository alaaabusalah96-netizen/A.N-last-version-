import React, { useState } from 'react';
import { Upload, AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { parseItemsCsv, ItemCsvResult, MAX_ITEM_CSV_BYTES } from '../../lib/itemsCsv.js';

interface Props { companyId: string; onImported: (count: number) => void | Promise<void> }

export function ItemsCsvImport({ companyId, onImported }: Props) {
  const [open, setOpen] = useState(false);
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<ItemCsvResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setError(null);
    if (!f) return;
    setFileName(f.name);
    if (f.size > MAX_ITEM_CSV_BYTES) {
      setResult(null);
      setError(`حجم الملف أكبر من الحد المسموح (${Math.round(MAX_ITEM_CSV_BYTES / 1024)} كيلوبايت). قسّم الملف`);
      return;
    }
    setResult(parseItemsCsv(await f.text()));
  };

  const submit = async () => {
    if (!result || result.rows.length === 0 || result.errors.length > 0) return;
    setBusy(true); setError(null);
    try {
      const res = await apiFetch('/api/inventory/items/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, items: result.rows }),
      });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.message || err.error || 'تعذر استيراد الأصناف'); }
      const n = result.rows.length;
      setResult(null); setFileName(''); setOpen(false);
      await onImported(n);
    } catch (e: any) {
      setError(e?.message || 'تعذر استيراد الأصناف');
    } finally { setBusy(false); }
  };

  return (
    <div className="w-full min-w-0" data-testid="items-csv-import">
      <div className="flex justify-end">
        <button type="button" onClick={() => setOpen(!open)} data-testid="items-csv-toggle" className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap">
          <Upload className="w-3.5 h-3.5" /><span>استيراد أصناف (CSV)</span>
        </button>
      </div>
      {open && (
        <div className="mt-3 p-4 bg-slate-900/90 border border-slate-800 rounded-2xl flex flex-col gap-3 text-xs text-slate-300 w-full max-w-3xl min-w-0">
          <p className="leading-6 break-words">الأعمدة: الكود والاسم (مطلوبان)، ثم الاسم بالإنجليزية ووحدة القياس. حتى 100 صنف. الاستيراد كله أو لا شيء: أى خطأ أو كود موجود يرفض الملف كله.</p>
          <input type="file" accept=".csv,text/csv" onChange={onFile} data-testid="items-csv-file" className="text-xs" />
          {fileName && result && (<div data-testid="items-csv-summary"><b className="text-white">{fileName}</b>: {result.rows.length} صنف صالح، {result.errors.length} خطأ</div>)}
          {result && result.errors.length > 0 && (
            <ul className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl break-words leading-6 list-none" data-testid="items-csv-errors">
              {result.errors.slice(0, 10).map((m, i) => <li key={i}>{m}</li>)}
              {result.errors.length > 10 && <li>... و{result.errors.length - 10} أخطاء أخرى</li>}
            </ul>
          )}
          {result && result.rows.length > 0 && (
            <div className="w-full overflow-x-auto"><table className="w-full text-right">
              <thead className="text-slate-400"><tr><th className="py-1 px-2">الكود</th><th className="py-1 px-2">الاسم</th><th className="py-1 px-2">وحدة القياس</th></tr></thead>
              <tbody>
                {result.rows.slice(0, 7).map((r, i) => (
                  <tr key={i} data-testid="items-csv-row"><td className="py-1 px-2 font-mono">{r.code}</td><td className="py-1 px-2">{r.nameAr}</td><td className="py-1 px-2">{r.uom || ''}</td></tr>
                ))}
              </tbody>
            </table></div>
          )}
          {error && (<div className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl flex items-center gap-2 break-words" data-testid="items-csv-error"><AlertCircle className="w-4 h-4" /><span>{error}</span></div>)}
          {result && result.rows.length > 0 && result.errors.length === 0 && (
            <div><button type="button" onClick={submit} disabled={busy} data-testid="items-csv-submit" className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold cursor-pointer">{busy ? 'جاري الاستيراد...' : `استيراد ${result.rows.length} صنف`}</button></div>
          )}
        </div>
      )}
    </div>
  );
}
