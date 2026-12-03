import React, { useState, useEffect } from 'react';
import { FileText, RefreshCw, AlertCircle, Calendar, ArrowLeftRight, PieChart, Landmark, Download, Wallet, Clock } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { PlCategoriesPanel } from './PlCategoriesPanel.js';
import { ComparativeView } from './ComparativeView.js';
import { CashFlowPanel } from './CashFlowPanel.js';
import {
  buildGeneralLedgerCsv,
  buildIncomeStatementCsv,
  buildBalanceSheetCsv,
  buildOpsCashSummaryCsv,
  buildOpsArApSummaryCsv,
  withBom,
} from '../../lib/csvExport.js';

interface AccountOption {
  id: string;
  code: string;
  nameAr: string;
}

interface ReportsPanelProps {
  companyId: string;
  canClassify?: boolean;
}

export function ReportsPanel({ companyId, canClassify = false }: ReportsPanelProps) {
  const [reportType, setReportType] = useState<'gl' | 'income' | 'balance' | 'ops-cash' | 'ops-aging' | 'cashflow'>('gl');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filter states
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [asOfDate, setAsOfDate] = useState<string>('');
  const [compare, setCompare] = useState(false);
  const [cmpFrom, setCmpFrom] = useState('');
  const [cmpTo, setCmpTo] = useState('');
  const [cmpAsOf, setCmpAsOf] = useState('');
  const [compareData, setCompareData] = useState<any | null>(null);

  // Report data states
  const [glData, setGlData] = useState<any | null>(null);
  const [incomeData, setIncomeData] = useState<any | null>(null);
  const [balanceData, setBalanceData] = useState<any | null>(null);
  const [opsCashData, setOpsCashData] = useState<any | null>(null);
  const [opsAgingData, setOpsAgingData] = useState<any | null>(null);

  useEffect(() => {
    async function loadAccounts() {
      if (!companyId) return;
      try {
        const res = await apiFetch(`/api/accounting/accounts?companyId=${companyId}`);
        if (res.ok) {
          const body = await res.json();
          const list: AccountOption[] = (body.accounts || []).filter((a: any) => a.isPostable);
          setAccounts(list);
          if (list.length > 0 && !selectedAccountId) {
            setSelectedAccountId(list[0].id);
          }
        }
      } catch {
        // ignore account list error
      }
    }
    loadAccounts();
  }, [companyId]);

  const loadReport = async () => {
    if (!companyId) return;
    setLoading(true);
    setError(null);
    try {
      if (reportType === 'gl') {
        if (!selectedAccountId) {
          setError('يرجى اختيار الحساب المحاسبي لعرض الأستاذ العام');
          setLoading(false);
          return;
        }
        const params = new URLSearchParams({
          companyId,
          accountId: selectedAccountId,
          ...(fromDate ? { fromDate } : {}),
          ...(toDate ? { toDate } : {}),
        });
        const res = await apiFetch(`/api/accounting/reports/general-ledger?${params.toString()}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'فشل تحميل الأستاذ العام');
        }
        const body = await res.json();
        setGlData(body.report);
      } else if (reportType === 'income') {
        const params = new URLSearchParams({
          companyId,
          ...(fromDate ? { fromDate } : {}),
          ...(toDate ? { toDate } : {}),
        });
        const res = await apiFetch(`/api/accounting/reports/income-statement?${params.toString()}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'فشل تحميل قائمة الدخل');
        }
        const body = await res.json();
        setIncomeData(body.report);
        if (compare) {
          const cp = new URLSearchParams({ companyId, fromDate, toDate, ...(cmpFrom ? { compareFromDate: cmpFrom } : {}), ...(cmpTo ? { compareToDate: cmpTo } : {}) });
          const cr = await apiFetch(`/api/accounting/reports/income-statement-comparative?${cp.toString()}`);
          const cb = await cr.json();
          if (!cr.ok) throw new Error(cb.message || cb.error || 'فشل تحميل المقارنة');
          setCompareData(cb.report);
        } else setCompareData(null);
      } else if (reportType === 'balance') {
        const params = new URLSearchParams({
          companyId,
          ...(asOfDate ? { asOfDate } : {}),
        });
        const res = await apiFetch(`/api/accounting/reports/balance-sheet?${params.toString()}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'فشل تحميل الميزانية العمومية');
        }
        const body = await res.json();
        setBalanceData(body.report);
        if (compare) {
          const cp = new URLSearchParams({ companyId, asOfDate, ...(cmpAsOf ? { compareAsOfDate: cmpAsOf } : {}) });
          const cr = await apiFetch(`/api/accounting/reports/balance-sheet-comparative?${cp.toString()}`);
          const cb = await cr.json();
          if (!cr.ok) throw new Error(cb.message || cb.error || 'فشل تحميل المقارنة');
          setCompareData(cb.report);
        } else setCompareData(null);
      } else if (reportType === 'ops-cash') {
        const res = await apiFetch(`/api/accounting/reports/ops-cash-summary?companyId=${companyId}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'فشل تحميل ملخص النقدية والبنوك');
        }
        const body = await res.json();
        setOpsCashData(body.report);
      } else if (reportType === 'ops-aging') {
        const res = await apiFetch(`/api/accounting/reports/ops-ar-ap-aging?companyId=${companyId}${asOfDate ? `&asOfDate=${asOfDate}` : ''}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'فشل تحميل ملخص أعمار الذمم');
        }
        const body = await res.json();
        setOpsAgingData(body.report);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ في جلب التقرير المالي');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport();
  }, [reportType, companyId]);

  const handleExportCsv = () => {
    let csv = '';
    let filename = 'report.csv';

    if (reportType === 'gl' && glData) {
      filename = `general-ledger-${glData.accountCode || 'report'}.csv`;
      csv = buildGeneralLedgerCsv(glData);
    } else if (reportType === 'income' && incomeData) {
      filename = 'income-statement.csv';
      csv = buildIncomeStatementCsv(incomeData);
    } else if (reportType === 'balance' && balanceData) {
      filename = 'balance-sheet.csv';
      csv = buildBalanceSheetCsv(balanceData);
    } else if (reportType === 'ops-cash' && opsCashData) {
      filename = 'ops-cash-bank-summary.csv';
      csv = buildOpsCashSummaryCsv(opsCashData);
    } else if (reportType === 'ops-aging' && opsAgingData) {
      filename = 'ops-ar-ap-aging.csv';
      csv = buildOpsArApSummaryCsv(opsAgingData);
    }

    if (!csv) return;

    const blob = new Blob([withBom(csv)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="w-full flex flex-col gap-6" dir="rtl">
      {/* Report Header & Filter Card */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl backdrop-blur-md flex flex-col gap-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">التقارير المالية والختامية</h3>
              <p className="text-xs text-slate-400">كشوفات الأستاذ وقائمة الدخل والميزانية العمومية المبنية على القيود المرحلة فقط</p>
            </div>
          </div>

          {/* Report Subtabs */}
          <div className="flex flex-wrap items-center gap-2 bg-slate-950 p-1.5 rounded-xl border border-slate-800">
            <button
              onClick={() => setReportType('gl')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                reportType === 'gl' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>الأستاذ العام (General Ledger)</span>
            </button>
            <button
              onClick={() => setReportType('income')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                reportType === 'income' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <PieChart className="w-3.5 h-3.5" />
              <span>قائمة الدخل (Income Statement)</span>
            </button>
            <button
              onClick={() => setReportType('balance')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                reportType === 'balance' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Landmark className="w-3.5 h-3.5" />
              <span>الميزانية العمومية</span>
            </button>
            <button
              onClick={() => setReportType('ops-cash')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                reportType === 'ops-cash' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>ملخص النقدية والبنوك</span>
            </button>
            <button
              onClick={() => setReportType('ops-aging')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                reportType === 'ops-aging' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>ملخص أعمار الذمم</span>
            </button>
            <button
              onClick={() => setReportType('cashflow')}
              data-testid="tab-cashflow"
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                reportType === 'cashflow' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>التدفقات النقدية</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className={reportType === 'cashflow' ? 'hidden' : "grid grid-cols-1 md:grid-cols-5 gap-4 items-end"}>
          {reportType === 'gl' && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-300">الحساب المحاسبي:</label>
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 focus:outline-none focus:border-indigo-500"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.code} - {acc.nameAr}
                  </option>
                ))}
              </select>
            </div>
          )}

          {reportType !== 'balance' ? (
            <>
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">من تاريخ:</label>
                <div className="relative">
                  <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 pl-9 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-slate-300">إلى تاريخ:</label>
                <div className="relative">
                  <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 pl-9 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-300">حتى تاريخ (As of Date):</label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="date"
                  value={asOfDate}
                  onChange={(e) => setAsOfDate(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-3 py-2 pl-9 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          )}

          {(reportType === 'income' || reportType === 'balance') && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-2"><input type="checkbox" aria-label="مقارنة بفترة سابقة" checked={compare} onChange={(e) => setCompare(e.target.checked)} />مقارنة بفترة سابقة (الافتراضي: الفترة السابقة مباشرة)</label>
              {compare && reportType === 'income' && (<div className="flex gap-2"><input type="date" aria-label="بداية فترة المقارنة" value={cmpFrom} onChange={(e) => setCmpFrom(e.target.value)} className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-2 py-1" /><input type="date" aria-label="نهاية فترة المقارنة" value={cmpTo} onChange={(e) => setCmpTo(e.target.value)} className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-2 py-1" /></div>)}
              {compare && reportType === 'balance' && (<input type="date" aria-label="تاريخ المقارنة" value={cmpAsOf} onChange={(e) => setCmpAsOf(e.target.value)} className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-2 py-1" />)}
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={loadReport}
              disabled={loading}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-indigo-600/20 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>عرض</span>
            </button>
            <button
              onClick={handleExportCsv}
              disabled={loading || (!glData && !incomeData && !balanceData && !opsCashData && !opsAgingData)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-emerald-600/20 cursor-pointer"
              title="تصدير CSV مع دعم اللغة العربية UTF-8 BOM"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تصدير CSV</span>
            </button>
          </div>
        </div>
      </div>

      {/* Error View */}
      {error && (
        <div className="p-4 bg-red-950/40 border border-red-800/60 rounded-xl text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Loading View */}
      {loading && (
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-12 text-center flex flex-col items-center gap-3">
          <RefreshCw className="w-8 h-8 text-indigo-400 animate-spin" />
          <span className="text-xs text-slate-400">جاري تجميع التقرير المالي...</span>
        </div>
      )}

      {reportType === 'cashflow' && <CashFlowPanel companyId={companyId} />}

      {/* Report Content View */}
      {!loading && !error && (
        <>
          {reportType === 'gl' && glData && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4 text-xs">
                <div>
                  <span className="text-slate-400">الحساب: </span>
                  <span className="font-bold text-white">{glData.accountCode} - {glData.accountNameAr}</span>
                </div>
                <div>
                  <span className="text-slate-400">الرصيد الافتتاحي: </span>
                  <span className="font-bold text-indigo-300 font-mono">{glData.openingBalance}</span>
                </div>
                <div>
                  <span className="text-slate-400">إجمالي المدين: </span>
                  <span className="font-bold text-emerald-400 font-mono">{glData.totalDebit}</span>
                </div>
                <div>
                  <span className="text-slate-400">إجمالي الدائن: </span>
                  <span className="font-bold text-amber-400 font-mono">{glData.totalCredit}</span>
                </div>
                <div>
                  <span className="text-slate-400">الرصيد الختامي: </span>
                  <span className="font-bold text-white font-mono">{glData.closingBalance}</span>
                </div>
              </div>

              {glData.rows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">لا توجد حركات مرحّلة في هذه الفترة</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 font-semibold">
                        <th className="py-2.5 px-3">تاريخ القيد</th>
                        <th className="py-2.5 px-3">البيان</th>
                        <th className="py-2.5 px-3">مدين</th>
                        <th className="py-2.5 px-3">دائن</th>
                        <th className="py-2.5 px-3">الرصيد التراكمي</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50">
                      {glData.rows.map((row: any, idx: number) => (
                        <tr key={idx} className="hover:bg-slate-800/30">
                          <td className="py-2.5 px-3 text-slate-300 font-mono">{row.entryDate}</td>
                          <td className="py-2.5 px-3 text-slate-200">{row.lineMemo || '-'}</td>
                          <td className="py-2.5 px-3 text-emerald-400 font-mono">{row.debit}</td>
                          <td className="py-2.5 px-3 text-amber-400 font-mono">{row.credit}</td>
                          <td className="py-2.5 px-3 text-white font-bold font-mono">{row.runningBalance}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {reportType === 'income' && incomeData && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col gap-6">
              {/* Revenue Section */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between border-b border-emerald-500/30 pb-2">
                  <h4 className="text-sm font-bold text-emerald-400">الإيرادات (Revenues)</h4>
                  <span className="font-mono font-bold text-emerald-400 text-sm">{incomeData.totalRevenue}</span>
                </div>
                {incomeData.revenue.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">لا توجد إيرادات مرحّلة في الفترة</div>
                ) : (
                  <div className="divide-y divide-slate-800/50">
                    {incomeData.revenue.map((r: any) => (
                      <div key={r.accountId} className="flex justify-between py-2 text-xs">
                        <span className="text-slate-300">{r.accountCode} - {r.accountNameAr}</span>
                        <span className="font-mono text-slate-200">{r.amount}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Expenses Section */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between border-b border-amber-500/30 pb-2">
                  <h4 className="text-sm font-bold text-amber-400">المصروفات (Expenses)</h4>
                  <span className="font-mono font-bold text-amber-400 text-sm">{incomeData.totalExpenses}</span>
                </div>
                {incomeData.expenses.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">لا توجد مصروفات مرحّلة في الفترة</div>
                ) : (
                  <div className="divide-y divide-slate-800/50">
                    {incomeData.expenses.map((r: any) => (
                      <div key={r.accountId} className="flex justify-between py-2 text-xs">
                        <span className="text-slate-300">{r.accountCode} - {r.accountNameAr}</span>
                        <span className="font-mono text-slate-200">{r.amount}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Net Income */}
              <div className="pt-4 border-t border-slate-700 flex items-center justify-between bg-slate-950/60 p-4 rounded-xl">
                <span className="text-sm font-bold text-white">صافي الدخل (Net Income):</span>
                <span className="text-base font-extrabold text-indigo-400 font-mono">{incomeData.netIncome}</span>
              </div>

              {incomeData.categories && (
                <div className="flex flex-col gap-1 text-sm text-slate-200" data-testid="income-categories">
                  <div className="flex justify-between"><span>الربح التشغيلي</span><span className="font-mono">{incomeData.operatingProfit}</span></div>
                  <div className="flex justify-between"><span>إيرادات ومصروفات استثمارية</span><span className="font-mono">{incomeData.categories.investing}</span></div>
                  <div className="flex justify-between font-bold"><span>الربح قبل التمويل وضرائب الدخل</span><span className="font-mono">{incomeData.profitBeforeFinancingAndIncomeTaxes}</span></div>
                  <div className="flex justify-between"><span>تكاليف وإيرادات التمويل</span><span className="font-mono">{incomeData.categories.financing}</span></div>
                  <div className="flex justify-between"><span>ضرائب الدخل</span><span className="font-mono">{incomeData.categories.incomeTaxes}</span></div>
                  {incomeData.unclassifiedAccounts > 0 && <div className="text-amber-400" data-testid="income-unclassified">{incomeData.unclassifiedAccounts} حساب غير مصنف ويظهر ضمن التشغيلي</div>}
                </div>
              )}
              <PlCategoriesPanel companyId={companyId} canEdit={canClassify} onChanged={() => void 0} />
            </div>
          )}

          {reportType === 'income' && compare && <ComparativeView kind="income" data={compareData} />}
          {reportType === 'balance' && compare && <ComparativeView kind="balance" data={compareData} />}

          {reportType === 'balance' && balanceData && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col gap-6">
              {/* Assets */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between border-b border-blue-500/30 pb-2">
                  <h4 className="text-sm font-bold text-blue-400">الأصول (Assets)</h4>
                  <span className="font-mono font-bold text-blue-400 text-sm">{balanceData.totalAssets}</span>
                </div>
                {balanceData.assets.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">لا توجد أصول مرحّلة</div>
                ) : (
                  <div className="divide-y divide-slate-800/50">
                    {balanceData.assets.map((r: any) => (
                      <div key={r.accountId} className="flex justify-between py-2 text-xs">
                        <span className="text-slate-300">{r.accountCode} - {r.accountNameAr}</span>
                        <span className="font-mono text-slate-200">{r.amount}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Liabilities */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between border-b border-rose-500/30 pb-2">
                  <h4 className="text-sm font-bold text-rose-400">الالتزامات (Liabilities)</h4>
                  <span className="font-mono font-bold text-rose-400 text-sm">{balanceData.totalLiabilities}</span>
                </div>
                {balanceData.liabilities.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">لا توجد التزامات مرحّلة</div>
                ) : (
                  <div className="divide-y divide-slate-800/50">
                    {balanceData.liabilities.map((r: any) => (
                      <div key={r.accountId} className="flex justify-between py-2 text-xs">
                        <span className="text-slate-300">{r.accountCode} - {r.accountNameAr}</span>
                        <span className="font-mono text-slate-200">{r.amount}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Equity */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between border-b border-purple-500/30 pb-2">
                  <h4 className="text-sm font-bold text-purple-400">حقوق الملكية (Equity)</h4>
                  <span className="font-mono font-bold text-purple-400 text-sm">{balanceData.totalEquity}</span>
                </div>
                {balanceData.equity.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">لا توجد حسابات حقوق ملكية مرحّلة</div>
                ) : (
                  <div className="divide-y divide-slate-800/50">
                    {balanceData.equity.map((r: any) => (
                      <div key={r.accountId} className="flex justify-between py-2 text-xs">
                        <span className="text-slate-300">{r.accountCode ? `${r.accountCode} - ` : ''}{r.accountNameAr}</span>
                        <span className="font-mono text-slate-200">{r.amount}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Total Balance Sheet Check */}
              <div className="pt-4 border-t border-slate-700 flex flex-col md:flex-row items-center justify-between gap-3 bg-slate-950/60 p-4 rounded-xl text-xs">
                <div>
                  <span className="text-slate-400">إجمالي الأصول: </span>
                  <span className="font-bold text-white font-mono text-sm">{balanceData.totalAssets}</span>
                </div>
                <div>
                  <span className="text-slate-400">إجمالي الالتزامات وحقوق الملكية: </span>
                  <span className="font-bold text-white font-mono text-sm">{balanceData.totalLiabilitiesAndEquity}</span>
                </div>
                <div>
                  {balanceData.isBalanced ? (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-400 font-semibold border border-emerald-500/30">
                      الميزانية متوازنة
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-red-500/20 text-red-400 font-semibold border border-red-500/30">
                      الميزانية غير متوازنة
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {reportType === 'ops-cash' && opsCashData && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col gap-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">إجمالي الصناديق النقدية</div>
                  <div className="font-mono tabular-nums font-bold text-emerald-400 text-sm">{opsCashData.totalCashBalance}</div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">إجمالي الأرصدة البنكية</div>
                  <div className="font-mono tabular-nums font-bold text-indigo-400 text-sm">{opsCashData.totalBankBalance}</div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">إجمالي السيولة المتاحة</div>
                  <div className="font-mono tabular-nums font-bold text-white text-sm">{opsCashData.totalLiquidityPosition}</div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">عهد الموظفين المفتوحة ({opsCashData.openCustodiesCount})</div>
                  <div className="font-mono tabular-nums font-bold text-amber-400 text-sm">{opsCashData.totalOpenCustodyAmount}</div>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-slate-200 mb-2">الصناديق والخزائن النقدية</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">الرمز</th>
                        <th className="py-2 px-3">اسم الصندوق</th>
                        <th className="py-2 px-3">افتتاحي</th>
                        <th className="py-2 px-3">إجمالي الوارد</th>
                        <th className="py-2 px-3">إجمالي الصادر</th>
                        <th className="py-2 px-3">الرصيد الحالي</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsCashData.registers || []).length === 0 ? (
                        <tr><td colSpan={6} className="py-4 text-center text-slate-400">لا توجد صناديق نقدية</td></tr>
                      ) : opsCashData.registers.map((r: any) => (
                        <tr key={r.id}>
                          <td className="py-2 px-3 font-mono text-indigo-300">{r.code}</td>
                          <td className="py-2 px-3">{r.nameAr}</td>
                          <td className="py-2 px-3 font-mono tabular-nums">{r.openingBalance}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-emerald-400">{r.totalIn}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-rose-400">{r.totalOut}</td>
                          <td className="py-2 px-3 font-mono tabular-nums font-bold text-white">{r.currentBalance}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-slate-200 mb-2">الحسابات البنكية</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">الرمز</th>
                        <th className="py-2 px-3">الحساب / البنك</th>
                        <th className="py-2 px-3">العملة</th>
                        <th className="py-2 px-3">الرصيد الدفتري</th>
                        <th className="py-2 px-3">حركات كشف معلقة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsCashData.banks || []).length === 0 ? (
                        <tr><td colSpan={5} className="py-4 text-center text-slate-400">لا توجد حسابات بنكية</td></tr>
                      ) : opsCashData.banks.map((b: any) => (
                        <tr key={b.id}>
                          <td className="py-2 px-3 font-mono text-indigo-300">{b.code}</td>
                          <td className="py-2 px-3">{b.nameAr} ({b.bankName})</td>
                          <td className="py-2 px-3 font-mono">{b.currencyCode}</td>
                          <td className="py-2 px-3 font-mono tabular-nums font-bold text-white">{b.bookBalance}</td>
                          <td className="py-2 px-3 font-mono text-amber-400">{b.unmatchedStatementCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {reportType === 'ops-aging' && opsAgingData && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col gap-6">
              <div className="text-xs text-slate-300" data-testid="aging-cutoff-line">
                تاريخ القطع: <span className="font-mono tabular-nums text-white">{opsAgingData.cutOffDate ?? '—'}</span>
                {' '}— كل الأرصدة والمكوّنات والتحكم محسوبة بتاريخ الترحيل لحد اليوم ده.
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">إجمالي الذمم المدينة (العملاء - AR)</div>
                  <div className="font-mono tabular-nums font-bold text-emerald-400 text-sm">{opsAgingData.ar.totalOpen}</div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ar-credit-net-line">
                    أرصدة دائنة للعملاء: <span className="font-mono tabular-nums text-cyan-300">{opsAgingData.ar.totalCredit ?? '0.00'}</span>
                    {' · '}صافي الفواتير: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.totalNet ?? opsAgingData.ar.totalOpen}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ar-control-line">
                    رصيد {opsAgingData.ar.controlAccountCode ?? '1200'} من الأستاذ العام: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.controlNet ?? '—'}</span>
                    {' · '}أرصدة الأطراف: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.equation?.partyNet ?? opsAgingData.ar.totalNet ?? '—'}</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5" data-testid="ar-control-basis">
                    أساس الرقم: كل القيود المرحّلة على حساب التحكم بدون فلتر تاريخ — يقابل ميزان المراجعة بدون تاريخ.
                  </div>
                  {opsAgingData.ar.controlAccountWarning && (
                    <div className="text-[10px] mt-1 px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-800 text-amber-300" data-testid="ar-control-warning">
                      {opsAgingData.ar.controlAccountWarning}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ar-reversed-line">
                    فواتير معكوسة مستبعدة من المفتوح: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.reversedInvoiceCount ?? 0}</span>
                    {' · '}المبلغ: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.reversedOpenAmount ?? '0.00'}</span>
                  </div>
                  <div className="text-[11px] mt-1" data-testid="ar-unexplained-line">
                    غير مفسر: <span className={`font-mono tabular-nums ${Number(opsAgingData.ar.unexplained ?? 0) === 0 ? 'text-emerald-400' : 'text-rose-400 font-bold'}`} data-testid="ar-unexplained">{opsAgingData.ar.unexplained ?? '—'}</span>
                    {opsAgingData.ar.reconciles === false && (
                      <span className="ms-2 px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-800 text-rose-300 text-[10px] font-bold" data-testid="ar-reconcile-fail">FAIL — التقرير لا يطابق الأستاذ</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 font-mono tabular-nums" data-testid="ar-equation">
                    {opsAgingData.ar.equation?.controlNet ?? '—'} = {opsAgingData.ar.equation?.partyNet ?? '—'} + {opsAgingData.ar.equation?.componentsTotal ?? '—'} + {opsAgingData.ar.equation?.unexplained ?? '—'}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5" data-testid="ar-equation-basis">
                    ميزان المراجعة لازم يتقارن على نفس الأساس (بدون تاريخ). لو حطّيت تاريخ، الفرق هو المستندات المستقبلية وهي ظاهرة كمكوّن مسمّى.
                  </div>
                  {(opsAgingData.ar.ledgerTypes || []).map((t: any, i: number) => (
                    <div key={`ar-type-${i}`} className="text-[10px] text-slate-400 mt-0.5" data-testid="ar-ledger-type">
                      {t.label} · {t.entryCount} قيد · <span className="font-mono tabular-nums">{t.amount}</span>
                      {t.references && t.references.length > 0 ? ` · ${t.references.join(', ')}` : ''}
                    </div>
                  ))}
                  {(opsAgingData.ar.components || []).map((c: any, i: number) => (
                    <div key={`ar-component-${i}`} className="text-[10px] text-amber-300 mt-0.5" data-testid="ar-component">
                      مكوّن مسمّى: {c.label} · {c.entryCount} قيد · <span className="font-mono tabular-nums">{c.amount}</span>
                      {c.references && c.references.length > 0 ? ` · ${c.references.join(', ')}` : ''}
                    </div>
                  ))}
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">إجمالي الذمم الدائنة (الموردون - AP)</div>
                  <div className="font-mono tabular-nums font-bold text-rose-400 text-sm">{opsAgingData.ap.totalOpen}</div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ap-credit-net-line">
                    أرصدة دائنة لنا عند الموردين: <span className="font-mono tabular-nums text-cyan-300">{opsAgingData.ap.totalCredit ?? '0.00'}</span>
                    {' · '}صافي الفواتير: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.totalNet ?? opsAgingData.ap.totalOpen}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ap-control-line">
                    رصيد {opsAgingData.ap.controlAccountCode ?? '2100'} من الأستاذ العام: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.controlNet ?? '—'}</span>
                    {' · '}أرصدة الأطراف: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.equation?.partyNet ?? opsAgingData.ap.totalNet ?? '—'}</span>
                  </div>
                  {opsAgingData.ap.controlAccountWarning && (
                    <div className="text-[10px] mt-1 px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-800 text-amber-300" data-testid="ap-control-warning">
                      {opsAgingData.ap.controlAccountWarning}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ap-reversed-line">
                    مستندات معكوسة مستبعدة من المفتوح: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.reversedInvoiceCount ?? 0}</span>
                    {' · '}المبلغ: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.reversedOpenAmount ?? '0.00'}</span>
                  </div>
                  <div className="text-[11px] mt-1" data-testid="ap-unexplained-line">
                    غير مفسر: <span className={`font-mono tabular-nums ${Number(opsAgingData.ap.unexplained ?? 0) === 0 ? 'text-emerald-400' : 'text-rose-400 font-bold'}`} data-testid="ap-unexplained">{opsAgingData.ap.unexplained ?? '—'}</span>
                    {opsAgingData.ap.reconciles === false && (
                      <span className="ms-2 px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-800 text-rose-300 text-[10px] font-bold" data-testid="ap-reconcile-fail">FAIL — التقرير لا يطابق الأستاذ</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 font-mono tabular-nums" data-testid="ap-equation">
                    {opsAgingData.ap.equation?.controlNet ?? '—'} = {opsAgingData.ap.equation?.partyNet ?? '—'} + {opsAgingData.ap.equation?.componentsTotal ?? '—'} + {opsAgingData.ap.equation?.unexplained ?? '—'}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5" data-testid="ap-equation-basis">
                    أساس رقم التحكم: كل القيود المرحّلة بدون فلتر تاريخ — يقابل ميزان المراجعة بدون تاريخ.
                  </div>
                  {(opsAgingData.ap.ledgerTypes || []).map((t: any, i: number) => (
                    <div key={`ap-type-${i}`} className="text-[10px] text-slate-400 mt-0.5" data-testid="ap-ledger-type">
                      {t.label} · {t.entryCount} قيد · <span className="font-mono tabular-nums">{t.amount}</span>
                      {t.references && t.references.length > 0 ? ` · ${t.references.join(', ')}` : ''}
                    </div>
                  ))}
                  {(opsAgingData.ap.components || []).map((c: any, i: number) => (
                    <div key={`ap-component-${i}`} className="text-[10px] text-amber-300 mt-0.5" data-testid="ap-component">
                      مكوّن مسمّى: {c.label} · {c.entryCount} قيد · <span className="font-mono tabular-nums">{c.amount}</span>
                      {c.references && c.references.length > 0 ? ` · ${c.references.join(', ')}` : ''}
                    </div>
                  ))}
                </div>

              <div className="border border-slate-800 rounded-xl p-3.5 bg-slate-950/50" data-testid="docs-after-cutoff">
                <div className="text-xs font-semibold text-slate-200 mb-1">حركات بتاريخ مستند بعد تاريخ القطع</div>
                <div className="text-[10px] text-slate-400 mb-2">
                  قسم معلوماتي: المستندات دي تاريخها بعد {opsAgingData.cutOffDate ?? '—'} لكن قيودها مرحّلة في أو قبل التاريخ ده.
                  مش داخلة في الأساس ولا في المكوّنات ولا في التحكم — بتتعرض هنا بس.
                </div>
                {(['ar', 'ap'] as const).map((side) => {
                  const sec = opsAgingData[side]?.documentsAfterCutOff;
                  const label = side === 'ar' ? 'ذمم مدينة' : 'ذمم دائنة';
                  if (!sec || !sec.rows || sec.rows.length === 0) {
                    return (
                      <div key={`doc-after-${side}`} className="text-[10px] text-slate-400" data-testid={`docs-after-cutoff-${side}`}>
                        {label}: لا توجد حركات بتاريخ مستند بعد تاريخ القطع.
                      </div>
                    );
                  }
                  return (
                    <div key={`doc-after-${side}`} className="mt-1" data-testid={`docs-after-cutoff-${side}`}>
                      <div className="text-[11px] text-slate-300">
                        {label}: {sec.count} حركة · إجمالي <span className="font-mono tabular-nums text-white">{sec.total}</span>
                      </div>
                      {sec.rows.map((r: any, i: number) => (
                        <div key={`doc-after-row-${side}-${i}`} className="text-[10px] text-slate-400">
                          {r.type} · {r.reference ?? '—'} · {r.docDate} · <span className="font-mono tabular-nums">{r.amount}</span>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">صافي الذمم (AR - AP)</div>
                  <div className="font-mono tabular-nums font-bold text-indigo-400 text-sm">{opsAgingData.netReceivablesMinusPayables}</div>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-emerald-400 mb-2">أعمار الذمم المدينة (العملاء)</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">العميل</th>
                        <th className="py-2 px-3">الفواتير</th>
                        <th className="py-2 px-3">0 - 30 يوم</th>
                        <th className="py-2 px-3">31 - 60 يوم</th>
                        <th className="py-2 px-3">61+ يوم</th>
                        <th className="py-2 px-3">الإجمالي</th>
                        <th className="py-2 px-3">رصيد دائن</th>
                        <th className="py-2 px-3">الصافي</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsAgingData.ar.customers || []).length === 0 ? (
                        <tr><td colSpan={8} className="py-4 text-center text-slate-400">لا توجد مستحقات عملاء مفتوحة</td></tr>
                      ) : opsAgingData.ar.customers.map((c: any) => (
                        <tr key={c.customerId}>
                          <td className="py-2 px-3">{c.customerCode} - {c.customerNameAr}</td>
                          <td className="py-2 px-3 font-mono">{c.invoiceCount}</td>
                          <td className="py-2 px-3 font-mono tabular-nums">{c.bucket0To30}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-amber-400">{c.bucket31To60}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-rose-400">{c.bucket61Plus}</td>
                          <td className="py-2 px-3 font-mono tabular-nums font-bold text-white">{c.totalOpenAmount}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-cyan-300">{c.creditBalance ?? '0.00'}</td>
                          <td className="py-2 px-3 font-mono tabular-nums font-bold text-white">{c.netBalance ?? c.totalOpenAmount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-rose-400 mb-2">أعمار الذمم الدائنة (الموردون)</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">المورد</th>
                        <th className="py-2 px-3">الفواتير</th>
                        <th className="py-2 px-3">0 - 30 يوم</th>
                        <th className="py-2 px-3">31 - 60 يوم</th>
                        <th className="py-2 px-3">61+ يوم</th>
                        <th className="py-2 px-3">الإجمالي</th>
                        <th className="py-2 px-3">رصيد دائن لنا</th>
                        <th className="py-2 px-3">الصافي</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsAgingData.ap.suppliers || []).length === 0 ? (
                        <tr><td colSpan={8} className="py-4 text-center text-slate-400">لا توجد مستحقات موردين مفتوحة</td></tr>
                      ) : opsAgingData.ap.suppliers.map((s: any) => (
                        <tr key={s.supplierId}>
                          <td className="py-2 px-3">{s.supplierCode} - {s.supplierNameAr}</td>
                          <td className="py-2 px-3 font-mono">{s.invoiceCount}</td>
                          <td className="py-2 px-3 font-mono tabular-nums">{s.bucket0To30}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-amber-400">{s.bucket31To60}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-rose-400">{s.bucket61Plus}</td>
                          <td className="py-2 px-3 font-mono tabular-nums font-bold text-white">{s.totalOpenAmount}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-cyan-300">{s.creditBalance ?? '0.00'}</td>
                          <td className="py-2 px-3 font-mono tabular-nums font-bold text-white">{s.netBalance ?? s.totalOpenAmount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-3 text-xs bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 flex items-center justify-between gap-3" data-testid="ap-grni-line">
                    <div>
                      <div className="text-slate-200 font-semibold">بضاعة مستلمة ولم تُفوتر بعد</div>
                      <div className="text-slate-400 text-[11px]">التزام على استلام بضاعة قبل وصول فاتورة المورد{opsAgingData.ap.receivedNotInvoicedAccountCode ? ` (حساب ${opsAgingData.ap.receivedNotInvoicedAccountCode})` : ''}. ليس ضمن إجمالي المستحق المفوتر أعلاه، ويظهر منفصلاً في الميزانية.</div>
                    </div>
                    <div className="font-mono tabular-nums font-bold text-amber-400 text-sm">{opsAgingData.ap.receivedNotInvoiced ?? '0.00'}</div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
