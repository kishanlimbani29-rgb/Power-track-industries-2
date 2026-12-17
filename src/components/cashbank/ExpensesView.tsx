// Expenses (side menu: Money > Expenses; visible with Cash & Bank access).
// One month at a time: total, then a row per expense. Salary and Rides come from staff and driver payments;
// the other rows are the expense types you pay from Cash & Bank (Rent, Light bill ...). Money received back
// from an expense (a refund) is taken off that row. Everything is read from Cash & Bank entries.

import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCashBank } from '../../hooks/useCashBank';
import { useExpenseCategories } from '../../hooks/useExpenses';
import { allExpenseTypes, buildExpenseReport, ExpenseRow, shiftMonth } from '../../utils/expenseUtils';
import { fmtDayMonYear, fmtMonthLongYear, istTodayISO } from '../../utils/ridesUtils';
import { formatINR } from '../../utils/tradeMath';
import { requestCashBankScreen } from './startScreen';

const money = (n: number) => formatINR(n, Math.abs(n % 1) > 0.004);
const AVATARS = [
  'bg-indigo-100 text-indigo-800',
  'bg-pink-100 text-pink-800',
  'bg-green-100 text-green-800',
  'bg-amber-100 text-amber-800',
  'bg-sky-100 text-sky-800',
  'bg-purple-100 text-purple-800',
  'bg-orange-100 text-orange-800',
];

export const ExpensesView: React.FC<{ onOpenCashBank: () => void }> = ({ onOpenCashBank }) => {
  const { permissions } = useAuth();
  const canManage = Boolean(permissions.canManageCashBank);
  const { accounts, entries, loaded, error } = useCashBank(canManage);
  const { categories } = useExpenseCategories(canManage);
  const today = istTodayISO();
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const types = useMemo(() => allExpenseTypes(categories.map((c) => ({ id: c.id, name: c.name }))), [categories]);
  const report = useMemo(() => buildExpenseReport(entries, types, month), [entries, types, month]);
  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);

  if (!canManage) return null;
  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  const monthLabel = fmtMonthLongYear(month);
  const hasAnything = report.rows.some((r) => r.count > 0);

  const goPay = () => {
    requestCashBankScreen('pay');
    onOpenCashBank();
  };

  const tag = (r: ExpenseRow) =>
    r.kind === 'salary' ? (
      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-violet-50 text-violet-700">Staff</span>
    ) : r.kind === 'rides' ? (
      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-sky-50 text-sky-700">Driver</span>
    ) : null;

  const sub = (r: ExpenseRow) => {
    if (r.count === 0) return 'No entries';
    const n = `${r.count} ${r.kind === 'type' ? (r.count === 1 ? 'entry' : 'entries') : r.count === 1 ? 'payment' : 'payments'}`;
    return r.received > 0.009 ? `${n} · ${money(r.received)} received` : n;
  };

  return (
    <div className="max-w-5xl mx-auto pb-24 space-y-4">
      <div className="flex items-center gap-3">
        <h2 className="flex-1 min-w-0 text-lg font-bold text-slate-900">Expenses</h2>
        <button
          type="button"
          onClick={goPay}
          className="h-11 px-4 rounded-xl bg-slate-900 text-white text-sm font-bold whitespace-nowrap cursor-pointer"
        >
          Pay expense
        </button>
      </div>
      {error && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">{error}</div>}

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-5 lg:items-start space-y-4 lg:space-y-0">
        <div className="space-y-4 lg:order-2 lg:sticky lg:top-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => {
                setMonth(shiftMonth(month, -1));
                setOpenKey(null);
              }}
              className="w-10 h-10 rounded-xl border border-slate-200 bg-white flex items-center justify-center cursor-pointer"
            >
              <ChevronLeft className="w-[18px] h-[18px]" />
            </button>
            <div className="text-base font-bold text-slate-900">{monthLabel}</div>
            <button
              type="button"
              aria-label="Next month"
              disabled={month >= thisMonth}
              onClick={() => {
                setMonth(shiftMonth(month, 1));
                setOpenKey(null);
              }}
              className="w-10 h-10 rounded-xl border border-slate-200 bg-white flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-default"
            >
              <ChevronRight className="w-[18px] h-[18px]" />
            </button>
          </div>
          <div className="bg-slate-900 text-white rounded-2xl p-4 space-y-3">
            <div className="text-[11px] font-bold tracking-wider text-slate-300 uppercase">Total expenses · {monthLabel}</div>
            <div className="font-mono text-3xl font-bold">{money(report.total)}</div>
            <div className="flex gap-2.5">
              <div className="flex-1 bg-white/10 rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-bold tracking-wider text-slate-300">STAFF &amp; DRIVERS</div>
                <div className="font-mono text-sm font-semibold mt-0.5">{money(report.autoTotal)}</div>
              </div>
              <div className="flex-1 bg-white/10 rounded-xl px-3 py-2.5">
                <div className="text-[10px] font-bold tracking-wider text-slate-300">OTHER</div>
                <div className="font-mono text-sm font-semibold mt-0.5">{money(report.typedTotal)}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden lg:order-1">
          {report.rows.map((r, i) => {
            const open = openKey === r.key;
            const rowEntries = r.entryIds
              .map((id) => byId.get(id))
              .filter((e): e is NonNullable<typeof e> => Boolean(e))
              .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
            return (
              <div key={r.key} className="border-b border-slate-100 last:border-b-0">
                <button
                  type="button"
                  onClick={() => setOpenKey(open ? null : r.key)}
                  aria-expanded={open}
                  className="w-full text-left px-3.5 py-3 flex items-center gap-3 cursor-pointer hover:bg-slate-50"
                >
                  <div className={`w-9 h-9 rounded-[10px] shrink-0 flex items-center justify-center text-sm font-bold ${AVATARS[i % AVATARS.length]}`}>
                    {r.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[15px] font-bold text-slate-900">{r.name}</span>
                      {tag(r)}
                      <span className="text-xs text-slate-500">{sub(r)}</span>
                    </div>
                    <div className="h-[5px] rounded-full bg-slate-100 mt-2">
                      <div className="h-[5px] rounded-full bg-indigo-700" style={{ width: `${r.net > 0 ? Math.max(r.share, 2) : 0}%` }} />
                    </div>
                  </div>
                  <div className="text-right shrink-0 w-24">
                    <div className="font-mono text-[15px] font-bold text-slate-900">{money(r.net)}</div>
                    <div className="text-xs text-slate-500">{r.share}%</div>
                  </div>
                  <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
                </button>
                {open && (
                  <div className="px-3.5 pb-3 bg-slate-50/60">
                    {rowEntries.length === 0 ? (
                      <div className="text-xs text-slate-500 py-2">No entries in {monthLabel}</div>
                    ) : (
                      rowEntries.map((e) => (
                        <div key={e.id} className="flex items-baseline gap-2 py-1.5 border-t border-slate-100 first:border-t-0">
                          <div className="flex-1 min-w-0">
                            <div className="text-[13px] font-semibold text-slate-800 truncate">
                              {fmtDayMonYear(e.date).replace(/ \d{4}$/, '')}
                              {r.kind !== 'type' || e.note ? ` · ${r.kind !== 'type' ? e.title : e.note}` : ''}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">{accounts.find((a) => a.id === e.accountId)?.name || ''}</div>
                          </div>
                          <div className={`font-mono text-[13px] font-bold ${e.kind === 'in' ? 'text-emerald-700' : 'text-slate-900'}`}>
                            {e.kind === 'in' ? '+' : ''}
                            {money(e.amount)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {!hasAnything && (
        <div className="text-center text-sm text-slate-500">
          No expenses in {monthLabel}.
        </div>
      )}
    </div>
  );
};

export default ExpensesView;
