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
          setError('ÙØ±Ø¬Ù Ø§Ø®ØªÙØ§Ø± Ø§ÙØ­Ø³Ø§Ø¨ Ø§ÙÙØ­Ø§Ø³Ø¨Ù ÙØ¹Ø±Ø¶ Ø§ÙØ£Ø³ØªØ§Ø° Ø§ÙØ¹Ø§Ù');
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
          throw new Error(errBody.message || errBody.error || 'ÙØ´Ù ØªØ­ÙÙÙ Ø§ÙØ£Ø³ØªØ§Ø° Ø§ÙØ¹Ø§Ù');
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
          throw new Error(errBody.message || errBody.error || 'ÙØ´Ù ØªØ­ÙÙÙ ÙØ§Ø¦ÙØ© Ø§ÙØ¯Ø®Ù');
        }
        const body = await res.json();
        setIncomeData(body.report);
        if (compare) {
          const cp = new URLSearchParams({ companyId, fromDate, toDate, ...(cmpFrom ? { compareFromDate: cmpFrom } : {}), ...(cmpTo ? { compareToDate: cmpTo } : {}) });
          const cr = await apiFetch(`/api/accounting/reports/income-statement-comparative?${cp.toString()}`);
          const cb = await cr.json();
          if (!cr.ok) throw new Error(cb.message || cb.error || 'ÙØ´Ù ØªØ­ÙÙÙ Ø§ÙÙÙØ§Ø±ÙØ©');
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
          throw new Error(errBody.message || errBody.error || 'ÙØ´Ù ØªØ­ÙÙÙ Ø§ÙÙÙØ²Ø§ÙÙØ© Ø§ÙØ¹ÙÙÙÙØ©');
        }
        const body = await res.json();
        setBalanceData(body.report);
        if (compare) {
          const cp = new URLSearchParams({ companyId, asOfDate, ...(cmpAsOf ? { compareAsOfDate: cmpAsOf } : {}) });
          const cr = await apiFetch(`/api/accounting/reports/balance-sheet-comparative?${cp.toString()}`);
          const cb = await cr.json();
          if (!cr.ok) throw new Error(cb.message || cb.error || 'ÙØ´Ù ØªØ­ÙÙÙ Ø§ÙÙÙØ§Ø±ÙØ©');
          setCompareData(cb.report);
        } else setCompareData(null);
      } else if (reportType === 'ops-cash') {
        const res = await apiFetch(`/api/accounting/reports/ops-cash-summary?companyId=${companyId}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'ÙØ´Ù ØªØ­ÙÙÙ ÙÙØ®Øµ Ø§ÙÙÙØ¯ÙØ© ÙØ§ÙØ¨ÙÙÙ');
        }
        const body = await res.json();
        setOpsCashData(body.report);
      } else if (reportType === 'ops-aging') {
        const res = await apiFetch(`/api/accounting/reports/ops-ar-ap-aging?companyId=${companyId}`);
        if (!res.ok) {
          const errBody = await res.json();
          throw new Error(errBody.message || errBody.error || 'ÙØ´Ù ØªØ­ÙÙÙ ÙÙØ®Øµ Ø£Ø¹ÙØ§Ø± Ø§ÙØ°ÙÙ');
        }
        const body = await res.json();
        setOpsAgingData(body.report);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ø®Ø·Ø£ ÙÙ Ø¬ÙØ¨ Ø§ÙØªÙØ±ÙØ± Ø§ÙÙØ§ÙÙ');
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
              <h3 className="text-base font-bold text-white">Ø§ÙØªÙØ§Ø±ÙØ± Ø§ÙÙØ§ÙÙØ© ÙØ§ÙØ®ØªØ§ÙÙØ©</h3>
              <p className="text-xs text-slate-400">ÙØ´ÙÙØ§Øª Ø§ÙØ£Ø³ØªØ§Ø° ÙÙØ§Ø¦ÙØ© Ø§ÙØ¯Ø®Ù ÙØ§ÙÙÙØ²Ø§ÙÙØ© Ø§ÙØ¹ÙÙÙÙØ© Ø§ÙÙØ¨ÙÙØ© Ø¹ÙÙ Ø§ÙÙÙÙØ¯ Ø§ÙÙØ±Ø­ÙØ© ÙÙØ·</p>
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
              <span>Ø§ÙØ£Ø³ØªØ§Ø° Ø§ÙØ¹Ø§Ù (General Ledger)</span>
            </button>
            <button
              onClick={() => setReportType('income')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                reportType === 'income' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <PieChart className="w-3.5 h-3.5" />
              <span>ÙØ§Ø¦ÙØ© Ø§ÙØ¯Ø®Ù (Income Statement)</span>
            </button>
            <button
              onClick={() => setReportType('balance')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                reportType === 'balance' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Landmark className="w-3.5 h-3.5" />
              <span>Ø§ÙÙÙØ²Ø§ÙÙØ© Ø§ÙØ¹ÙÙÙÙØ©</span>
            </button>
            <button
              onClick={() => setReportType('ops-cash')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                reportType === 'ops-cash' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>ÙÙØ®Øµ Ø§ÙÙÙØ¯ÙØ© ÙØ§ÙØ¨ÙÙÙ</span>
            </button>
            <button
              onClick={() => setReportType('ops-aging')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                reportType === 'ops-aging' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>ÙÙØ®Øµ Ø£Ø¹ÙØ§Ø± Ø§ÙØ°ÙÙ</span>
            </button>
            <button
              onClick={() => setReportType('cashflow')}
              data-testid="tab-cashflow"
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                reportType === 'cashflow' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>Ø§ÙØªØ¯ÙÙØ§Øª Ø§ÙÙÙØ¯ÙØ©</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className={reportType === 'cashflow' ? 'hidden' : "grid grid-cols-1 md:grid-cols-5 gap-4 items-end"}>
          {reportType === 'gl' && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-300">Ø§ÙØ­Ø³Ø§Ø¨ Ø§ÙÙØ­Ø§Ø³Ø¨Ù:</label>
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
                <label className="text-xs font-semibold text-slate-300">ÙÙ ØªØ§Ø±ÙØ®:</label>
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
                <label className="text-xs font-semibold text-slate-300">Ø¥ÙÙ ØªØ§Ø±ÙØ®:</label>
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
              <label className="text-xs font-semibold text-slate-300">Ø­ØªÙ ØªØ§Ø±ÙØ® (As of Date):</label>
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
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-2"><input type="checkbox" aria-label="ÙÙØ§Ø±ÙØ© Ø¨ÙØªØ±Ø© Ø³Ø§Ø¨ÙØ©" checked={compare} onChange={(e) => setCompare(e.target.checked)} />ÙÙØ§Ø±ÙØ© Ø¨ÙØªØ±Ø© Ø³Ø§Ø¨ÙØ© (Ø§ÙØ§ÙØªØ±Ø§Ø¶Ù: Ø§ÙÙØªØ±Ø© Ø§ÙØ³Ø§Ø¨ÙØ© ÙØ¨Ø§Ø´Ø±Ø©)</label>
              {compare && reportType === 'income' && (<div className="flex gap-2"><input type="date" aria-label="Ø¨Ø¯Ø§ÙØ© ÙØªØ±Ø© Ø§ÙÙÙØ§Ø±ÙØ©" value={cmpFrom} onChange={(e) => setCmpFrom(e.target.value)} className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-2 py-1" /><input type="date" aria-label="ÙÙØ§ÙØ© ÙØªØ±Ø© Ø§ÙÙÙØ§Ø±ÙØ©" value={cmpTo} onChange={(e) => setCmpTo(e.target.value)} className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-2 py-1" /></div>)}
              {compare && reportType === 'balance' && (<input type="date" aria-label="ØªØ§Ø±ÙØ® Ø§ÙÙÙØ§Ø±ÙØ©" value={cmpAsOf} onChange={(e) => setCmpAsOf(e.target.value)} className="bg-slate-950 border border-slate-800 text-slate-200 text-xs rounded-xl px-2 py-1" />)}
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={loadReport}
              disabled={loading}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-indigo-600/20 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Ø¹Ø±Ø¶</span>
            </button>
            <button
              onClick={handleExportCsv}
              disabled={loading || (!glData && !incomeData && !balanceData && !opsCashData && !opsAgingData)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-emerald-600/20 cursor-pointer"
              title="ØªØµØ¯ÙØ± CSV ÙØ¹ Ø¯Ø¹Ù Ø§ÙÙØºØ© Ø§ÙØ¹Ø±Ø¨ÙØ© UTF-8 BOM"
            >
              <Download className="w-3.5 h-3.5" />
              <span>ØªØµØ¯ÙØ± CSV</span>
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
          <span className="text-xs text-slate-400">Ø¬Ø§Ø±Ù ØªØ¬ÙÙØ¹ Ø§ÙØªÙØ±ÙØ± Ø§ÙÙØ§ÙÙ...</span>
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
                  <span className="text-slate-400">Ø§ÙØ­Ø³Ø§Ø¨: </span>
                  <span className="font-bold text-white">{glData.accountCode} - {glData.accountNameAr}</span>
                </div>
                <div>
                  <span className="text-slate-400">Ø§ÙØ±ØµÙØ¯ Ø§ÙØ§ÙØªØªØ§Ø­Ù: </span>
                  <span className="font-bold text-indigo-300 font-mono">{glData.openingBalance}</span>
                </div>
                <div>
                  <span className="text-slate-400">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙÙØ¯ÙÙ: </span>
                  <span className="font-bold text-emerald-400 font-mono">{glData.totalDebit}</span>
                </div>
                <div>
                  <span className="text-slate-400">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ¯Ø§Ø¦Ù: </span>
                  <span className="font-bold text-amber-400 font-mono">{glData.totalCredit}</span>
                </div>
                <div>
                  <span className="text-slate-400">Ø§ÙØ±ØµÙØ¯ Ø§ÙØ®ØªØ§ÙÙ: </span>
                  <span className="font-bold text-white font-mono">{glData.closingBalance}</span>
                </div>
              </div>

              {glData.rows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">ÙØ§ ØªÙØ¬Ø¯ Ø­Ø±ÙØ§Øª ÙØ±Ø­ÙÙØ© ÙÙ ÙØ°Ù Ø§ÙÙØªØ±Ø©</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 font-semibold">
                        <th className="py-2.5 px-3">ØªØ§Ø±ÙØ® Ø§ÙÙÙØ¯</th>
                        <th className="py-2.5 px-3">Ø§ÙØ¨ÙØ§Ù</th>
                        <th className="py-2.5 px-3">ÙØ¯ÙÙ</th>
                        <th className="py-2.5 px-3">Ø¯Ø§Ø¦Ù</th>
                        <th className="py-2.5 px-3">Ø§ÙØ±ØµÙØ¯ Ø§ÙØªØ±Ø§ÙÙÙ</th>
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
                  <h4 className="text-sm font-bold text-emerald-400">Ø§ÙØ¥ÙØ±Ø§Ø¯Ø§Øª (Revenues)</h4>
                  <span className="font-mono font-bold text-emerald-400 text-sm">{incomeData.totalRevenue}</span>
                </div>
                {incomeData.revenue.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">ÙØ§ ØªÙØ¬Ø¯ Ø¥ÙØ±Ø§Ø¯Ø§Øª ÙØ±Ø­ÙÙØ© ÙÙ Ø§ÙÙØªØ±Ø©</div>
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
                  <h4 className="text-sm font-bold text-amber-400">Ø§ÙÙØµØ±ÙÙØ§Øª (Expenses)</h4>
                  <span className="font-mono font-bold text-amber-400 text-sm">{incomeData.totalExpenses}</span>
                </div>
                {incomeData.expenses.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">ÙØ§ ØªÙØ¬Ø¯ ÙØµØ±ÙÙØ§Øª ÙØ±Ø­ÙÙØ© ÙÙ Ø§ÙÙØªØ±Ø©</div>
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
                <span className="text-sm font-bold text-white">ØµØ§ÙÙ Ø§ÙØ¯Ø®Ù (Net Income):</span>
                <span className="text-base font-extrabold text-indigo-400 font-mono">{incomeData.netIncome}</span>
              </div>

              {incomeData.categories && (
                <div className="flex flex-col gap-1 text-sm text-slate-200" data-testid="income-categories">
                  <div className="flex justify-between"><span>Ø§ÙØ±Ø¨Ø­ Ø§ÙØªØ´ØºÙÙÙ</span><span className="font-mono">{incomeData.operatingProfit}</span></div>
                  <div className="flex justify-between"><span>Ø¥ÙØ±Ø§Ø¯Ø§Øª ÙÙØµØ±ÙÙØ§Øª Ø§Ø³ØªØ«ÙØ§Ø±ÙØ©</span><span className="font-mono">{incomeData.categories.investing}</span></div>
                  <div className="flex justify-between font-bold"><span>Ø§ÙØ±Ø¨Ø­ ÙØ¨Ù Ø§ÙØªÙÙÙÙ ÙØ¶Ø±Ø§Ø¦Ø¨ Ø§ÙØ¯Ø®Ù</span><span className="font-mono">{incomeData.profitBeforeFinancingAndIncomeTaxes}</span></div>
                  <div className="flex justify-between"><span>ØªÙØ§ÙÙÙ ÙØ¥ÙØ±Ø§Ø¯Ø§Øª Ø§ÙØªÙÙÙÙ</span><span className="font-mono">{incomeData.categories.financing}</span></div>
                  <div className="flex justify-between"><span>Ø¶Ø±Ø§Ø¦Ø¨ Ø§ÙØ¯Ø®Ù</span><span className="font-mono">{incomeData.categories.incomeTaxes}</span></div>
                  {incomeData.unclassifiedAccounts > 0 && <div className="text-amber-400" data-testid="income-unclassified">{incomeData.unclassifiedAccounts} Ø­Ø³Ø§Ø¨ ØºÙØ± ÙØµÙÙ ÙÙØ¸ÙØ± Ø¶ÙÙ Ø§ÙØªØ´ØºÙÙÙ</div>}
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
                  <h4 className="text-sm font-bold text-blue-400">Ø§ÙØ£ØµÙÙ (Assets)</h4>
                  <span className="font-mono font-bold text-blue-400 text-sm">{balanceData.totalAssets}</span>
                </div>
                {balanceData.assets.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">ÙØ§ ØªÙØ¬Ø¯ Ø£ØµÙÙ ÙØ±Ø­ÙÙØ©</div>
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
                  <h4 className="text-sm font-bold text-rose-400">Ø§ÙØ§ÙØªØ²Ø§ÙØ§Øª (Liabilities)</h4>
                  <span className="font-mono font-bold text-rose-400 text-sm">{balanceData.totalLiabilities}</span>
                </div>
                {balanceData.liabilities.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">ÙØ§ ØªÙØ¬Ø¯ Ø§ÙØªØ²Ø§ÙØ§Øª ÙØ±Ø­ÙÙØ©</div>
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
                  <h4 className="text-sm font-bold text-purple-400">Ø­ÙÙÙ Ø§ÙÙÙÙÙØ© (Equity)</h4>
                  <span className="font-mono font-bold text-purple-400 text-sm">{balanceData.totalEquity}</span>
                </div>
                {balanceData.equity.length === 0 ? (
                  <div className="py-3 text-xs text-slate-400">ÙØ§ ØªÙØ¬Ø¯ Ø­Ø³Ø§Ø¨Ø§Øª Ø­ÙÙÙ ÙÙÙÙØ© ÙØ±Ø­ÙÙØ©</div>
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
                  <span className="text-slate-400">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ£ØµÙÙ: </span>
                  <span className="font-bold text-white font-mono text-sm">{balanceData.totalAssets}</span>
                </div>
                <div>
                  <span className="text-slate-400">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ§ÙØªØ²Ø§ÙØ§Øª ÙØ­ÙÙÙ Ø§ÙÙÙÙÙØ©: </span>
                  <span className="font-bold text-white font-mono text-sm">{balanceData.totalLiabilitiesAndEquity}</span>
                </div>
                <div>
                  {balanceData.isBalanced ? (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-400 font-semibold border border-emerald-500/30">
                      Ø§ÙÙÙØ²Ø§ÙÙØ© ÙØªÙØ§Ø²ÙØ©
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-red-500/20 text-red-400 font-semibold border border-red-500/30">
                      Ø§ÙÙÙØ²Ø§ÙÙØ© ØºÙØ± ÙØªÙØ§Ø²ÙØ©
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
                  <div className="text-slate-400 text-[11px] mb-1">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØµÙØ§Ø¯ÙÙ Ø§ÙÙÙØ¯ÙØ©</div>
                  <div className="font-mono tabular-nums font-bold text-emerald-400 text-sm">{opsCashData.totalCashBalance}</div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ£Ø±ØµØ¯Ø© Ø§ÙØ¨ÙÙÙØ©</div>
                  <div className="font-mono tabular-nums font-bold text-indigo-400 text-sm">{opsCashData.totalBankBalance}</div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ³ÙÙÙØ© Ø§ÙÙØªØ§Ø­Ø©</div>
                  <div className="font-mono tabular-nums font-bold text-white text-sm">{opsCashData.totalLiquidityPosition}</div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">Ø¹ÙØ¯ Ø§ÙÙÙØ¸ÙÙÙ Ø§ÙÙÙØªÙØ­Ø© ({opsCashData.openCustodiesCount})</div>
                  <div className="font-mono tabular-nums font-bold text-amber-400 text-sm">{opsCashData.totalOpenCustodyAmount}</div>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-slate-200 mb-2">Ø§ÙØµÙØ§Ø¯ÙÙ ÙØ§ÙØ®Ø²Ø§Ø¦Ù Ø§ÙÙÙØ¯ÙØ©</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">Ø§ÙØ±ÙØ²</th>
                        <th className="py-2 px-3">Ø§Ø³Ù Ø§ÙØµÙØ¯ÙÙ</th>
                        <th className="py-2 px-3">Ø§ÙØªØªØ§Ø­Ù</th>
                        <th className="py-2 px-3">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙÙØ§Ø±Ø¯</th>
                        <th className="py-2 px-3">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØµØ§Ø¯Ø±</th>
                        <th className="py-2 px-3">Ø§ÙØ±ØµÙØ¯ Ø§ÙØ­Ø§ÙÙ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsCashData.registers || []).length === 0 ? (
                        <tr><td colSpan={6} className="py-4 text-center text-slate-400">ÙØ§ ØªÙØ¬Ø¯ ØµÙØ§Ø¯ÙÙ ÙÙØ¯ÙØ©</td></tr>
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
                <h4 className="text-xs font-bold text-slate-200 mb-2">Ø§ÙØ­Ø³Ø§Ø¨Ø§Øª Ø§ÙØ¨ÙÙÙØ©</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">Ø§ÙØ±ÙØ²</th>
                        <th className="py-2 px-3">Ø§ÙØ­Ø³Ø§Ø¨ / Ø§ÙØ¨ÙÙ</th>
                        <th className="py-2 px-3">Ø§ÙØ¹ÙÙØ©</th>
                        <th className="py-2 px-3">Ø§ÙØ±ØµÙØ¯ Ø§ÙØ¯ÙØªØ±Ù</th>
                        <th className="py-2 px-3">Ø­Ø±ÙØ§Øª ÙØ´Ù ÙØ¹ÙÙØ©</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsCashData.banks || []).length === 0 ? (
                        <tr><td colSpan={5} className="py-4 text-center text-slate-400">ÙØ§ ØªÙØ¬Ø¯ Ø­Ø³Ø§Ø¨Ø§Øª Ø¨ÙÙÙØ©</td></tr>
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
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ°ÙÙ Ø§ÙÙØ¯ÙÙØ© (Ø§ÙØ¹ÙÙØ§Ø¡ - AR)</div>
                  <div className="font-mono tabular-nums font-bold text-emerald-400 text-sm">{opsAgingData.ar.totalOpen}</div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ar-credit-net-line">
                    Ø£Ø±ØµØ¯Ø© Ø¯Ø§Ø¦ÙØ© ÙÙØ¹ÙÙØ§Ø¡: <span className="font-mono tabular-nums text-cyan-300">{opsAgingData.ar.totalCredit ?? '0.00'}</span>
                    {' Â· '}ØµØ§ÙÙ Ø§ÙÙÙØ§ØªÙØ±: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.totalNet ?? opsAgingData.ar.totalOpen}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ar-control-line">
                    Ø±ØµÙØ¯ {opsAgingData.ar.controlAccountCode ?? '1200'} ÙÙ Ø§ÙØ£Ø³ØªØ§Ø° Ø§ÙØ¹Ø§Ù: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.controlNet ?? 'â'}</span>
                    {' Â· '}Ø£Ø±ØµØ¯Ø© Ø§ÙØ£Ø·Ø±Ø§Ù: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.equation?.partyNet ?? opsAgingData.ar.totalNet ?? 'â'}</span>
                  </div>
                  {opsAgingData.ar.controlAccountWarning && (
                    <div className="text-[10px] mt-1 px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-800 text-amber-300" data-testid="ar-control-warning">
                      {opsAgingData.ar.controlAccountWarning}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ar-reversed-line">
                    ÙÙØ§ØªÙØ± ÙØ¹ÙÙØ³Ø© ÙØ³ØªØ¨Ø¹Ø¯Ø© ÙÙ Ø§ÙÙÙØªÙØ­: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.reversedInvoiceCount ?? 0}</span>
                    {' Â· '}Ø§ÙÙØ¨ÙØº: <span className="font-mono tabular-nums text-white">{opsAgingData.ar.reversedOpenAmount ?? '0.00'}</span>
                  </div>
                  <div className="text-[11px] mt-1" data-testid="ar-unexplained-line">
                    ØºÙØ± ÙÙØ³Ø±: <span className={`font-mono tabular-nums ${Number(opsAgingData.ar.unexplained ?? 0) === 0 ? 'text-emerald-400' : 'text-rose-400 font-bold'}`} data-testid="ar-unexplained">{opsAgingData.ar.unexplained ?? 'â'}</span>
                    {opsAgingData.ar.reconciles === false && (
                      <span className="ms-2 px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-800 text-rose-300 text-[10px] font-bold" data-testid="ar-reconcile-fail">FAIL â Ø§ÙØªÙØ±ÙØ± ÙØ§ ÙØ·Ø§Ø¨Ù Ø§ÙØ£Ø³ØªØ§Ø°</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 font-mono tabular-nums" data-testid="ar-equation">
                    {opsAgingData.ar.equation?.controlNet ?? 'â'} = {opsAgingData.ar.equation?.partyNet ?? 'â'} + {opsAgingData.ar.equation?.componentsTotal ?? 'â'} + {opsAgingData.ar.equation?.unexplained ?? 'â'}
                  </div>
                  {(opsAgingData.ar.ledgerTypes || []).map((t: any, i: number) => (
                    <div key={`ar-type-${i}`} className="text-[10px] text-slate-400 mt-0.5" data-testid="ar-ledger-type">
                      {t.label} Â· {t.entryCount} ÙÙØ¯ Â· <span className="font-mono tabular-nums">{t.amount}</span>
                      {t.references && t.references.length > 0 ? ` Â· ${t.references.join(', ')}` : ''}
                    </div>
                  ))}
                  {(opsAgingData.ar.components || []).map((c: any, i: number) => (
                    <div key={`ar-component-${i}`} className="text-[10px] text-amber-300 mt-0.5" data-testid="ar-component">
                      ÙÙÙÙÙ ÙØ³ÙÙÙ: {c.label} Â· {c.entryCount} ÙÙØ¯ Â· <span className="font-mono tabular-nums">{c.amount}</span>
                      {c.references && c.references.length > 0 ? ` Â· ${c.references.join(', ')}` : ''}
                    </div>
                  ))}
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">Ø¥Ø¬ÙØ§ÙÙ Ø§ÙØ°ÙÙ Ø§ÙØ¯Ø§Ø¦ÙØ© (Ø§ÙÙÙØ±Ø¯ÙÙ - AP)</div>
                  <div className="font-mono tabular-nums font-bold text-rose-400 text-sm">{opsAgingData.ap.totalOpen}</div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ap-credit-net-line">
                    Ø£Ø±ØµØ¯Ø© Ø¯Ø§Ø¦ÙØ© ÙÙØ§ Ø¹ÙØ¯ Ø§ÙÙÙØ±Ø¯ÙÙ: <span className="font-mono tabular-nums text-cyan-300">{opsAgingData.ap.totalCredit ?? '0.00'}</span>
                    {' Â· '}ØµØ§ÙÙ Ø§ÙÙÙØ§ØªÙØ±: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.totalNet ?? opsAgingData.ap.totalOpen}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ap-control-line">
                    Ø±ØµÙØ¯ {opsAgingData.ap.controlAccountCode ?? '2100'} ÙÙ Ø§ÙØ£Ø³ØªØ§Ø° Ø§ÙØ¹Ø§Ù: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.controlNet ?? 'â'}</span>
                    {' Â· '}Ø£Ø±ØµØ¯Ø© Ø§ÙØ£Ø·Ø±Ø§Ù: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.equation?.partyNet ?? opsAgingData.ap.totalNet ?? 'â'}</span>
                  </div>
                  {opsAgingData.ap.controlAccountWarning && (
                    <div className="text-[10px] mt-1 px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-800 text-amber-300" data-testid="ap-control-warning">
                      {opsAgingData.ap.controlAccountWarning}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-400 mt-1" data-testid="ap-reversed-line">
                    ÙØ³ØªÙØ¯Ø§Øª ÙØ¹ÙÙØ³Ø© ÙØ³ØªØ¨Ø¹Ø¯Ø© ÙÙ Ø§ÙÙÙØªÙØ­: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.reversedInvoiceCount ?? 0}</span>
                    {' Â· '}Ø§ÙÙØ¨ÙØº: <span className="font-mono tabular-nums text-white">{opsAgingData.ap.reversedOpenAmount ?? '0.00'}</span>
                  </div>
                  <div className="text-[11px] mt-1" data-testid="ap-unexplained-line">
                    ØºÙØ± ÙÙØ³Ø±: <span className={`font-mono tabular-nums ${Number(opsAgingData.ap.unexplained ?? 0) === 0 ? 'text-emerald-400' : 'text-rose-400 font-bold'}`} data-testid="ap-unexplained">{opsAgingData.ap.unexplained ?? 'â'}</span>
                    {opsAgingData.ap.reconciles === false && (
                      <span className="ms-2 px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-800 text-rose-300 text-[10px] font-bold" data-testid="ap-reconcile-fail">FAIL â Ø§ÙØªÙØ±ÙØ± ÙØ§ ÙØ·Ø§Ø¨Ù Ø§ÙØ£Ø³ØªØ§Ø°</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 font-mono tabular-nums" data-testid="ap-equation">
                    {opsAgingData.ap.equation?.controlNet ?? 'â'} = {opsAgingData.ap.equation?.partyNet ?? 'â'} + {opsAgingData.ap.equation?.componentsTotal ?? 'â'} + {opsAgingData.ap.equation?.unexplained ?? 'â'}
                  </div>
                  {(opsAgingData.ap.ledgerTypes || []).map((t: any, i: number) => (
                    <div key={`ap-type-${i}`} className="text-[10px] text-slate-400 mt-0.5" data-testid="ap-ledger-type">
                      {t.label} Â· {t.entryCount} ÙÙØ¯ Â· <span className="font-mono tabular-nums">{t.amount}</span>
                      {t.references && t.references.length > 0 ? ` Â· ${t.references.join(', ')}` : ''}
                    </div>
                  ))}
                  {(opsAgingData.ap.components || []).map((c: any, i: number) => (
                    <div key={`ap-component-${i}`} className="text-[10px] text-amber-300 mt-0.5" data-testid="ap-component">
                      ÙÙÙÙÙ ÙØ³ÙÙÙ: {c.label} Â· {c.entryCount} ÙÙØ¯ Â· <span className="font-mono tabular-nums">{c.amount}</span>
                      {c.references && c.references.length > 0 ? ` Â· ${c.references.join(', ')}` : ''}
                    </div>
                  ))}
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                  <div className="text-slate-400 text-[11px] mb-1">ØµØ§ÙÙ Ø§ÙØ°ÙÙ (AR - AP)</div>
                  <div className="font-mono tabular-nums font-bold text-indigo-400 text-sm">{opsAgingData.netReceivablesMinusPayables}</div>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-bold text-emerald-400 mb-2">Ø£Ø¹ÙØ§Ø± Ø§ÙØ°ÙÙ Ø§ÙÙØ¯ÙÙØ© (Ø§ÙØ¹ÙÙØ§Ø¡)</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">Ø§ÙØ¹ÙÙÙ</th>
                        <th className="py-2 px-3">Ø§ÙÙÙØ§ØªÙØ±</th>
                        <th className="py-2 px-3">0 - 30 ÙÙÙ</th>
                        <th className="py-2 px-3">31 - 60 ÙÙÙ</th>
                        <th className="py-2 px-3">61+ ÙÙÙ</th>
                        <th className="py-2 px-3">Ø§ÙØ¥Ø¬ÙØ§ÙÙ</th>
                        <th className="py-2 px-3">Ø±ØµÙØ¯ Ø¯Ø§Ø¦Ù</th>
                        <th className="py-2 px-3">Ø§ÙØµØ§ÙÙ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsAgingData.ar.customers || []).length === 0 ? (
                        <tr><td colSpan={8} className="py-4 text-center text-slate-400">ÙØ§ ØªÙØ¬Ø¯ ÙØ³ØªØ­ÙØ§Øª Ø¹ÙÙØ§Ø¡ ÙÙØªÙØ­Ø©</td></tr>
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
                <h4 className="text-xs font-bold text-rose-400 mb-2">Ø£Ø¹ÙØ§Ø± Ø§ÙØ°ÙÙ Ø§ÙØ¯Ø§Ø¦ÙØ© (Ø§ÙÙÙØ±Ø¯ÙÙ)</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 px-3">Ø§ÙÙÙØ±Ø¯</th>
                        <th className="py-2 px-3">Ø§ÙÙÙØ§ØªÙØ±</th>
                        <th className="py-2 px-3">0 - 30 ÙÙÙ</th>
                        <th className="py-2 px-3">31 - 60 ÙÙÙ</th>
                        <th className="py-2 px-3">61+ ÙÙÙ</th>
                        <th className="py-2 px-3">Ø§ÙØ¥Ø¬ÙØ§ÙÙ</th>
                        <th className="py-2 px-3">Ø±ØµÙØ¯ Ø¯Ø§Ø¦Ù ÙÙØ§</th>
                        <th className="py-2 px-3">Ø§ÙØµØ§ÙÙ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/50 text-slate-200">
                      {(opsAgingData.ap.suppliers || []).length === 0 ? (
                        <tr><td colSpan={8} className="py-4 text-center text-slate-400">ÙØ§ ØªÙØ¬Ø¯ ÙØ³ØªØ­ÙØ§Øª ÙÙØ±Ø¯ÙÙ ÙÙØªÙØ­Ø©</td></tr>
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
                      <div className="text-slate-200 font-semibold">Ø¨Ø¶Ø§Ø¹Ø© ÙØ³ØªÙÙØ© ÙÙÙ ØªÙÙÙØªØ± Ø¨Ø¹Ø¯</div>
                      <div className="text-slate-400 text-[11px]">Ø§ÙØªØ²Ø§Ù Ø¹ÙÙ Ø§Ø³ØªÙØ§Ù Ø¨Ø¶Ø§Ø¹Ø© ÙØ¨Ù ÙØµÙÙ ÙØ§ØªÙØ±Ø© Ø§ÙÙÙØ±Ø¯{opsAgingData.ap.receivedNotInvoicedAccountCode ? ` (Ø­Ø³Ø§Ø¨ ${opsAgingData.ap.receivedNotInvoicedAccountCode})` : ''}. ÙÙØ³ Ø¶ÙÙ Ø¥Ø¬ÙØ§ÙÙ Ø§ÙÙØ³ØªØ­Ù Ø§ÙÙÙÙØªØ± Ø£Ø¹ÙØ§ÙØ ÙÙØ¸ÙØ± ÙÙÙØµÙØ§Ù ÙÙ Ø§ÙÙÙØ²Ø§ÙÙØ©.</div>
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
