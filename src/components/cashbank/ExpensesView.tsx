// Expenses (side menu: Money > Expenses; visible with Cash & Bank access).
// One month at a time: total, then a row per expense. Salary and Rides come from staff and driver payments;
// the other rows are the expense types you pay from Cash & Bank (Rent, Light bill ...). Money received back
// from an expense (a refund) is taken off that row. Everything is read from Cash & Bank entries.

import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { friendlyCashError, useCashBank } from '../../hooks/useCashBank';
import { addExpenseCategory, removeExpenseCategory, renameExpenseCategory, useExpenseCategories } from '../../hooks/useExpenses';
import {
  allExpenseTypes,
  buildExpenseLedger,
  buildExpenseReport,
  checkNewExpenseName,
  ExpenseRow,
  ExpenseType,
  expenseLedgerMonths,
  shiftMonth,
} from '../../utils/expenseUtils';
import { fmtMonthLongYear, istTodayISO } from '../../utils/ridesUtils';
import { formatINR } from '../../utils/tradeMath';
import type { CashAccount, CashEntry } from '../../types/inventory';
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
  const { permissions, realUserUid, realUserName } = useAuth();
  const canManage = Boolean(permissions.canManageCashBank);
  const { accounts, entries, loaded, error } = useCashBank(canManage);
  const { categories } = useExpenseCategories(canManage);
  const today = istTodayISO();
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [ledgerKey, setLedgerKey] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);

  const types = useMemo(() => allExpenseTypes(categories.map((c) => ({ id: c.id, name: c.name, removed: c.removed }))), [categories]);
  const report = useMemo(() => buildExpenseReport(entries, types, month), [entries, types, month]);

  if (!canManage) return null;
  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  if (managing) {
    return (
      <ManageTypesPage
        types={types}
        docIds={new Set(categories.map((c) => c.id))}
        entries={entries}
        actor={{ uid: realUserUid, name: realUserName || 'User' }}
        onBack={() => setManaging(false)}
      />
    );
  }

  const ledgerRow = ledgerKey ? report.rows.find((r) => r.key === ledgerKey) ?? null : null;
  if (ledgerKey) {
    return (
      <ExpenseLedgerPage
        rowKey={ledgerKey}
        name={ledgerRow?.name ?? 'Expense'}
        kind={ledgerRow?.kind ?? 'type'}
        entries={entries}
        accounts={accounts}
        thisMonth={thisMonth}
        startMonth={month}
        onBack={() => setLedgerKey(null)}
      />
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
          onClick={() => setManaging(true)}
          aria-label="Manage expense types"
          className="w-11 h-11 rounded-xl border border-slate-200 bg-white text-slate-700 flex items-center justify-center cursor-pointer"
        >
          <Settings className="w-5 h-5" />
        </button>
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
            return (
              <div key={r.key} className="border-b border-slate-100 last:border-b-0">
                <button
                  type="button"
                  onClick={() => setLedgerKey(r.key)}
                  aria-label={`Open ${r.name} ledger`}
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
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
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

// ---------------------------------------------------------------------------
// One expense as a ledger (same look as an account statement in Cash & Bank)
// ---------------------------------------------------------------------------

const ExpenseLedgerPage: React.FC<{
  rowKey: string;
  name: string;
  kind: ExpenseRow['kind'];
  entries: CashEntry[];
  accounts: CashAccount[];
  thisMonth: string;
  startMonth: string;
  onBack: () => void;
}> = ({ rowKey, name, kind, entries, accounts, thisMonth, startMonth, onBack }) => {
  const months = useMemo(() => expenseLedgerMonths(entries, rowKey, thisMonth), [entries, rowKey, thisMonth]);
  const [month, setMonth] = useState(months.includes(startMonth) ? startMonth : thisMonth);
  const led = useMemo(() => buildExpenseLedger(entries, rowKey, month), [entries, rowKey, month]);
  const cards: [string, string, string][] = [
    ['PAID', money(led.paid), 'text-rose-600'],
    ['RECEIVED', money(led.received), 'text-emerald-700'],
    ['NET', money(led.net), ''],
  ];
  return (
    <div className="max-w-3xl mx-auto pb-24 space-y-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="w-11 h-11 rounded-xl border border-slate-200 bg-white flex items-center justify-center cursor-pointer"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="flex-1 min-w-0">
          <h2 className="text-lg font-bold text-slate-900 truncate">{name}</h2>
          <div className="text-xs text-slate-500">{kind === 'salary' ? 'Staff payments' : kind === 'rides' ? 'Driver payments' : 'Expense'}</div>
        </div>
      </div>
      <select
        value={month}
        onChange={(e) => setMonth(e.target.value)}
        aria-label="Month"
        className="w-full h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold"
      >
        {months.map((m) => (
          <option key={m} value={m}>
            {fmtMonthLongYear(m)}
          </option>
        ))}
      </select>
      <div className="grid grid-cols-3 gap-2">
        {cards.map(([l, v, c]) => (
          <div key={l} className="bg-white border border-slate-200 rounded-xl p-2.5">
            <div className="text-[10px] font-bold tracking-wider text-slate-500">{l}</div>
            <div className={`font-mono text-xs font-bold mt-1 ${c}`}>{v}</div>
          </div>
        ))}
      </div>
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-100 text-[10px] tracking-wider text-slate-500">
              <th className="text-left p-2">DATE</th>
              <th className="text-left p-2">DETAIL</th>
              <th className="text-right p-2">PAID</th>
              <th className="text-right p-2">RECD</th>
              <th className="text-right p-2">TOTAL</th>
            </tr>
          </thead>
          <tbody>
            {led.rows.length === 0 && (
              <tr>
                <td colSpan={5} className="p-4 text-center text-slate-500">
                  No entries in {fmtMonthLongYear(month)}
                </td>
              </tr>
            )}
            {led.rows.map(({ entry, balance }) => {
              const detail = kind === 'type' ? entry.note || (entry.kind === 'in' ? 'Money received' : 'Paid') : entry.title;
              return (
                <tr key={entry.id} className="border-t border-slate-100 align-top">
                  <td className="p-2">{entry.date.slice(8)}</td>
                  <td className="p-2">
                    <div className="font-bold text-[12px]">{detail}</div>
                    <div className="text-[11px] text-slate-500">{accounts.find((a) => a.id === entry.accountId)?.name || ''}</div>
                  </td>
                  <td className="p-2 text-right font-mono text-rose-600">{entry.kind === 'out' ? money(entry.amount) : '–'}</td>
                  <td className="p-2 text-right font-mono text-emerald-700">{entry.kind === 'in' ? money(entry.amount) : '–'}</td>
                  <td className="p-2 text-right font-mono font-bold">{money(balance)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex justify-between p-3 bg-slate-100 border-t border-slate-200 text-xs">
          <b>Total · {fmtMonthLongYear(month)}</b>
          <b className="font-mono">{money(led.net)}</b>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Manage expense types: add, rename, remove
// ---------------------------------------------------------------------------

const Sheet: React.FC<{ onClose: () => void; children: React.ReactNode }> = ({ onClose, children }) => (
  <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-end md:items-center justify-center" onClick={onClose}>
    <div
      role="dialog"
      aria-modal="true"
      className="w-full md:max-w-sm bg-white rounded-t-3xl md:rounded-2xl p-5 pb-6 space-y-3"
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  </div>
);

const ManageTypesPage: React.FC<{
  types: ExpenseType[];
  docIds: Set<string>;
  entries: CashEntry[];
  actor: { uid: string; name: string };
  onBack: () => void;
}> = ({ types, docIds, entries, actor, onBack }) => {
  const [renaming, setRenaming] = useState<ExpenseType | null>(null);
  const [removing, setRemoving] = useState<ExpenseType | null>(null);
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const count = (id: string) => entries.filter((e) => e.expenseId === id).length;
  const close = () => {
    setRenaming(null);
    setRemoving(null);
    setAdding(false);
    setText('');
    setErr(null);
    setBusy(false);
  };
  const run = async (job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await job();
      close();
    } catch (e) {
      setErr(friendlyCashError(e));
      setBusy(false);
    }
  };
  const saveRename = () => {
    if (!renaming) return;
    const problem = checkNewExpenseName(text, types, renaming.id);
    if (problem) return setErr(problem);
    void run(() => renameExpenseCategory(actor, renaming.id, text, docIds.has(renaming.id)));
  };
  const saveNew = () => {
    const problem = checkNewExpenseName(text, types);
    if (problem) return setErr(problem);
    void run(() => addExpenseCategory(actor, text));
  };
  const confirmRemove = () => {
    if (!removing) return;
    void run(() => removeExpenseCategory(actor, removing.id, removing.name, docIds.has(removing.id)));
  };

  const iconBtn = 'w-11 h-11 rounded-xl border border-slate-200 bg-white flex items-center justify-center cursor-pointer shrink-0';
  const input = 'w-full h-12 rounded-xl border-2 border-indigo-600 px-3.5 text-base font-semibold outline-none';
  const errBox = err && <div className="text-sm text-rose-700">{err}</div>;

  return (
    <div className="max-w-3xl mx-auto pb-24 space-y-3">
      <div className="flex items-center gap-3">
        <button type="button" onClick={onBack} aria-label="Back" className={iconBtn}>
          <ChevronLeft className="w-5 h-5" />
        </button>
        <h2 className="flex-1 min-w-0 text-lg font-bold text-slate-900">Manage expense types</h2>
      </div>
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        {(['Salary', 'Rides'] as const).map((n, i) => (
          <div key={n} className="flex items-center gap-3 px-3.5 py-2.5 border-b border-slate-100">
            <div className={`w-9 h-9 rounded-[10px] shrink-0 flex items-center justify-center text-sm font-bold ${AVATARS[i % AVATARS.length]}`}>{n.charAt(0)}</div>
            <div className="flex-1 min-w-0 text-[15px] font-bold text-slate-900">{n}</div>
            <span className="px-2 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-500">Automatic</span>
          </div>
        ))}
        {types.map((t, i) => {
          const n = count(t.id);
          return (
            <div key={t.id} className="flex items-center gap-3 px-3.5 py-2.5 border-b border-slate-100">
              <div className={`w-9 h-9 rounded-[10px] shrink-0 flex items-center justify-center text-sm font-bold ${AVATARS[(i + 2) % AVATARS.length]}`}>
                {t.name.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[15px] font-bold text-slate-900 truncate">{t.name}</div>
                <div className="text-xs text-slate-500">{n === 0 ? 'No entries' : `${n} ${n === 1 ? 'entry' : 'entries'}`}</div>
              </div>
              <button
                type="button"
                aria-label={`Rename ${t.name}`}
                onClick={() => {
                  setRenaming(t);
                  setText(t.name);
                  setErr(null);
                }}
                className={iconBtn}
              >
                <Pencil className="w-[18px] h-[18px]" />
              </button>
              <button
                type="button"
                aria-label={`Remove ${t.name}`}
                onClick={() => {
                  setRemoving(t);
                  setErr(null);
                }}
                className={`${iconBtn} text-rose-700`}
              >
                <Trash2 className="w-[18px] h-[18px]" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => {
            setAdding(true);
            setText('');
            setErr(null);
          }}
          className="w-full flex items-center gap-3 px-3.5 py-3.5 text-[15px] font-bold text-indigo-700 cursor-pointer hover:bg-slate-50"
        >
          <Plus className="w-5 h-5" /> New expense type
        </button>
      </div>

      {(renaming || adding) && (
        <Sheet onClose={close}>
          <div className="text-lg font-extrabold text-slate-900">{renaming ? 'Rename expense' : 'New expense type'}</div>
          <input
            autoFocus
            value={text}
            maxLength={60}
            onChange={(e) => {
              setText(e.target.value);
              setErr(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && (renaming ? saveRename() : saveNew())}
            aria-label="Expense name"
            placeholder="Name"
            className={input}
          />
          {errBox}
          <div className="flex gap-2.5">
            <button type="button" onClick={close} className="flex-1 h-12 rounded-xl border border-slate-200 font-bold text-[15px] cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              onClick={renaming ? saveRename : saveNew}
              className="flex-1 h-12 rounded-xl bg-slate-900 text-white font-bold text-[15px] cursor-pointer flex items-center justify-center"
            >
              {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : renaming ? 'Save' : 'Add'}
            </button>
          </div>
        </Sheet>
      )}

      {removing && (
        <Sheet onClose={close}>
          <div className="text-lg font-extrabold text-slate-900">Remove {removing.name}?</div>
          <div className="text-sm text-slate-500 leading-relaxed">
            Past entries stay in your books under this name. It won&apos;t show in Pay or Receive anymore.
          </div>
          {errBox}
          <div className="flex gap-2.5 pt-1">
            <button type="button" onClick={close} className="flex-1 h-12 rounded-xl border border-slate-200 font-bold text-[15px] cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmRemove}
              className="flex-1 h-12 rounded-xl bg-rose-700 text-white font-bold text-[15px] cursor-pointer flex items-center justify-center"
            >
              {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Remove'}
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
};

export default ExpensesView;
