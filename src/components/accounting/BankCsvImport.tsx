import React, { useState } from 'react';
import { Upload, AlertCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { parseBankStatementCsv, BankCsvResult, MAX_BANK_CSV_BYTES } from '../../lib/bankCsv.js';

interface Props {
  companyId: string;
  bankAccountId: string;
  onImported: (count: number) => void | Promise<void>;
}

export function BankCsvImport({ companyId, bankAccountId, onImported }: Props) {
  const [open, setOpen] = useState(false);
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<BankCsvResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setError(null);
    if (!f) return;
    setFileName(f.name);
    if (f.size > MAX_BANK_CSV_BYTES) {
      setResult(null);
      setError(`حجم الملف أكبر من الحد المسموح (${Math.round(MAX_BANK_CSV_BYTES / 1024)} كيلوبايت). قسّم الكشف`);
      return;
    }
    setResult(parseBankStatementCsv(await f.text()));
  };

  const submit = async () => {
    if (!result || result.lines.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/banking/accounts/${bankAccountId}/statement-lines`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, lines: result.lines }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || err.error || 'تعذر استيراد كشف الحساب');
      }
      const n = result.lines.length;
      setResult(null);
      setFileName('');
      setOpen(false);
      await onImported(n);
    } catch (e: any) {
      setError(e?.message || 'تعذر استيراد كشف الحساب');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="inline-block" data-testid="bank-csv-import">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        data-testid="bank-csv-toggle"
        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-xl text-xs font-semibold cursor-pointer"
      >
        <Upload className="w-3.5 h-3.5" />
        <span>استيراد كشف بنك (CSV)</span>
      </button>
      {open && (
        <div className="mt-3 p-4 bg-slate-900/90 border border-slate-800 rounded-2xl flex flex-col gap-3 text-xs text-slate-300">
          <p>الأعمدة المطلوبة: التاريخ، البيان، ثم (مدين ودائن) أو عمود مبلغ واحد (السالب سحب والموجب إيداع). المرجع اختياري.</p>
          <input type="file" accept=".csv,text/csv" onChange={onFile} data-testid="bank-csv-file" className="text-xs" />
          {fileName && result && (
            <div data-testid="bank-csv-summary">
              <b className="text-white">{fileName}</b>: {result.lines.length} سطر صالح، {result.errors.length} خطأ
            </div>
          )}
          {result && result.errors.length > 0 && (
            <ul className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl" data-testid="bank-csv-errors">
              {result.errors.slice(0, 10).map((m, i) => <li key={i}>{m}</li>)}
              {result.errors.length > 10 && <li>... و{result.errors.length - 10} أخطاء أخرى</li>}
            </ul>
          )}
          {result && result.lines.length > 0 && (
            <table className="w-full text-right">
              <thead className="text-slate-400"><tr><th className="py-1 px-2">التاريخ</th><th className="py-1 px-2">البيان</th><th className="py-1 px-2">المرجع</th><th className="py-1 px-2">سحب</th><th className="py-1 px-2">إيداع</th></tr></thead>
              <tbody>
                {result.lines.slice(0, 7).map((l, i) => (
                  <tr key={i} data-testid="bank-csv-row">
                    <td className="py-1 px-2 font-mono">{l.statementDate}</td>
                    <td className="py-1 px-2">{l.description}</td>
                    <td className="py-1 px-2 font-mono">{l.reference || ''}</td>
                    <td className="py-1 px-2 font-mono">{Number(l.debitAmount) ? l.debitAmount : ''}</td>
                    <td className="py-1 px-2 font-mono">{Number(l.creditAmount) ? l.creditAmount : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {error && (
            <div className="px-3 py-2 bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl flex items-center gap-2" data-testid="bank-csv-error">
              <AlertCircle className="w-4 h-4" /><span>{error}</span>
            </div>
          )}
          {result && result.lines.length > 0 && (
            <div>
              <button
                type="button"
                onClick={submit}
                disabled={busy}
                data-testid="bank-csv-submit"
                className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                {busy ? 'جاري الاستيراد...' : `استيراد ${result.lines.length} سطر`}
              </button>
              {result.errors.length > 0 && <span className="mr-3 text-amber-300">سيتم تجاهل الأسطر الخاطئة</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
