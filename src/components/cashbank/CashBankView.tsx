// Cash & Bank (visible only when permissions.canManageCashBank is true):
// - Home: net balance, Receive / Pay buttons, every cash box, bank account and the OD account
// - Statement per account (month by month), edit account + opening balance, OD "Add interest"
// - Receive / Pay page: date on top, Cash | Bank switch, the day's entries as cards, one new entry below
//   (the party can be another of your own accounts = a transfer, or any name typed in)
// - Tap an entry: popup in the middle (X on top right). Edit in place; "Save changes" shows only after a change;
//   closing without saving keeps the entry as it was. Delete asks to confirm.
// Balances can never go below zero (OD: never past its limit); every save is checked first.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  Calendar,
  ChevronDown,
  Landmark,
  Loader2,
  Pencil,
  Plus,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import { collection, doc, onSnapshot, orderBy, query, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/AuthContext';
import { StaffLinkedEntry, usePaymentLinks } from './usePaymentLinks';
import { removeUndefinedFields, useInventory } from '../../context/InventoryContext';
import { useTrade } from '../../context/TradeContext';
import { recordDriverPayment, useOwnerRides } from '../../hooks/useRides';
import type { CashAccount, CashAccountType, CashEntry, DriverPayment, Purchase } from '../../types/inventory';
import {
  addCashAccount,
  addCashEntries,
  addCashTransfers,
  deleteCashAccount,
  deleteCashEntry,
  friendlyCashError,
  updateCashAccount,
  updateCashEntry,
  useCashBank,
} from '../../hooks/useCashBank';
import {
  accountBalance,
  buildStatement,
  calculateOdInterest,
  checkAccounts,
  interestMismatch,
  interestPeriod,
  monthName,
  statementMonths,
} from '../../utils/cashBankUtils';
import { computeDriverDue, fmtDayMonYear, fmtMonthLongYear, istTodayISO } from '../../utils/ridesUtils';
import { formatINR, moneyPosition, newId, round2 } from '../../utils/tradeMath';
import { buildCustomerAccounts, CustomerAccount } from '../trade/customerKhata';
import { buildSupplierSummaries, SupplierSummary } from '../trade/supplierKhata';
import { ErrorBox, useBackClose } from '../trade/TradeUI';
import { addExpenseCategory, useExpenseCategories } from '../../hooks/useExpenses';
import { allExpenseTypes, checkNewExpenseName, ExpenseType } from '../../utils/expenseUtils';
import { takeCashBankScreen } from './startScreen';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const money = (n: number) => formatINR(n, true);
const moneyShort = (n: number) => formatINR(n, Math.abs(n % 1) > 0.004);
const toNum = (v: string): number => {
  const n = parseFloat(String(v || '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const ordinal = (n: number): string => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};
const isCashType = (a: CashAccount) => a.type === 'cash';
const typeLabel = (t: CashAccountType) => (t === 'cash' ? 'Cash' : t === 'od' ? 'OD account' : 'Bank account');
const nextMonthFirst = (monthKey: string, day: number): string => {
  const [y, m] = monthKey.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const inputCls =
  'w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500';

type Screen =
  | { name: 'home' }
  | { name: 'statement'; id: string }
  | { name: 'money'; kind: 'receive' | 'pay' }
  | { name: 'account'; id?: string }
  | { name: 'interest'; id: string };

interface StaffPartyItem {
  id: string;
  name: string;
  toPay?: number;
}

interface DriverPartyItem {
  uid: string;
  name: string;
  due: number;
}

interface Ctx {
  accounts: CashAccount[];
  entries: CashEntry[];
  customers: CustomerAccount[];
  suppliers: SupplierSummary[];
  staffList: StaffPartyItem[];
  drivers: DriverPartyItem[];
  staffEntries: StaffLinkedEntry[];
  driverPayments: DriverPayment[];
  expenseTypes: ExpenseType[];
  addExpenseType: (name: string) => Promise<ExpenseType>;
  actor: { uid: string; name: string };
  today: string;
  toast: (title: string, message?: string, tone?: 'saving' | 'success' | 'error') => void;
  openEntry: (id: string) => void;
  goHome: () => void;
}

/** A centered popup with an X on the top right; the phone's Back button closes it. */
const CenterDialog: React.FC<{ title: string; subtitle?: string; onClose: () => void; children: React.ReactNode }> = ({
  title,
  subtitle,
  onClose,
  children,
}) => {
  useBackClose(true, onClose);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-slate-950/60" onClick={onClose} />
      <div className="relative w-full max-w-sm bg-white rounded-3xl shadow-2xl max-h-[90vh] overflow-y-auto p-4 space-y-3">
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <div className="text-[11px] font-bold tracking-wider text-slate-500 uppercase">{title}</div>
            {subtitle && <div className="text-base font-bold text-slate-900 truncate">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 -mt-1 -mr-1 rounded-full text-slate-500 hover:bg-slate-100 flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

const PageHeader: React.FC<{ title: string; subtitle?: string; onBack: () => void; right?: React.ReactNode }> = ({
  title,
  subtitle,
  onBack,
  right,
}) => (
  <div className="flex items-center gap-2 mb-4">
    <button
      type="button"
      onClick={onBack}
      aria-label="Back"
      className="w-10 h-10 -ml-2 rounded-xl text-slate-700 hover:bg-slate-100 flex items-center justify-center cursor-pointer shrink-0"
    >
      <ArrowLeft className="w-5 h-5" />
    </button>
    <div className="flex-1 min-w-0">
      <h2 className="text-base font-bold text-slate-900 leading-tight truncate">{title}</h2>
      {subtitle && <div className="text-xs text-slate-500 truncate">{subtitle}</div>}
    </div>
    {right}
  </div>
);

const Seg: React.FC<{ items: string[]; value: string; onChange: (v: string) => void }> = ({ items, value, onChange }) => (
  <div className="flex bg-slate-200 rounded-xl p-1 gap-0.5">
    {items.map((i) => (
      <button
        key={i}
        type="button"
        onClick={() => onChange(i)}
        className={`flex-1 py-2 rounded-lg text-sm font-semibold cursor-pointer ${
          i === value ? 'bg-white text-slate-900 shadow-2xs font-bold' : 'text-slate-500'
        }`}
      >
        {i}
      </button>
    ))}
  </div>
);

const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="text-[11px] font-bold tracking-wider text-slate-500 uppercase">{children}</div>
);

const DateButton: React.FC<{ value: string; max: string; onChange: (v: string) => void }> = ({ value, max, onChange }) => (
  <label className="flex items-center gap-1.5 h-10 px-2.5 bg-white border border-slate-300 rounded-xl text-slate-800 shrink-0">
    <Calendar className="w-4 h-4 text-slate-500" />
    <input
      type="date"
      value={value}
      max={max}
      onChange={(e) => e.target.value && onChange(e.target.value)}
      className="bg-transparent outline-none text-[13px] font-semibold w-[7.4rem]"
      aria-label="Date"
    />
  </label>
);

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export const CashBankView: React.FC = () => {
  const { permissions, teamMembers, role, realUserUid, realUserName } = useAuth();
  const { showActionToast } = useInventory();
  const trade = useTrade();
  const canManage = Boolean(permissions.canManageCashBank);
  const pAny = permissions as any;
  const canSeeSales = Boolean(permissions.canViewSalesOption);
  const canSeePurchases = Boolean(permissions.canViewPurchaseOption || permissions.canReceivePurchase);
  const canSeeStaff = Boolean(pAny.canViewStaffOption);
  const canSeeStaffSalary = Boolean(pAny.canViewStaffSalary);
  const canManageRides = Boolean(permissions.canManageRides);

  const { accounts, entries: rawEntries, loaded, error } = useCashBank(canManage);
  const { categories: customExpenseTypes } = useExpenseCategories(canManage);
  const expenseTypes = useMemo(
    () => allExpenseTypes(customExpenseTypes.map((c) => ({ id: c.id, name: c.name, removed: c.removed }))),
    [customExpenseTypes]
  );
  // An expense that was renamed shows its new name on every line (old entries were saved with the old name)
  const entries = useMemo(() => {
    const names = new Map(expenseTypes.map((t) => [t.id, t.name]));
    return rawEntries.map((e) => {
      const n = e.expenseId ? names.get(e.expenseId) : undefined;
      return n && n !== e.title ? { ...e, title: n } : e;
    });
  }, [rawEntries, expenseTypes]);
  const { rides, payments: driverPayments } = useOwnerRides(canManage && canManageRides);
  const [rawStaff, setRawStaff] = useState<{ id: string; name: string }[]>([]);
  const [staffEntries, setStaffEntries] = useState<StaffLinkedEntry[]>([]);

  useEffect(() => {
    if (canManage && canSeeSales) trade.loadAllTrade();
  }, [canManage, canSeeSales, trade.loadAllTrade]);

  useEffect(() => {
    if (!canManage || !canSeeStaff) {
      setRawStaff([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'staff'), orderBy('nameKey')),
      (snap) => {
        const list: { id: string; name: string }[] = [];
        snap.forEach((d) => {
          const data = d.data() as { name?: string };
          list.push({ id: d.id, name: (data.name || 'Staff').trim() });
        });
        setRawStaff(list);
      },
      (e) => console.warn('CashBank staff listener error:', e?.message || e)
    );
    return () => unsub();
  }, [canManage, canSeeStaff, role]);

  useEffect(() => {
    if (!canManage || !canSeeStaff || !canSeeStaffSalary) {
      setStaffEntries([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'staff_entries'), orderBy('date')),
      (snap) => {
        const list: StaffLinkedEntry[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as StaffLinkedEntry), id: d.id }));
        setStaffEntries(list);
      },
      (e) => console.warn('CashBank staff entries listener error:', e?.message || e)
    );
    return () => unsub();
  }, [canManage, canSeeStaff, canSeeStaffSalary, role]);

  const customers = useMemo<CustomerAccount[]>(() => {
    if (!canSeeSales) return [];
    return buildCustomerAccounts(
      trade.sales,
      trade.salesReturns,
      trade.customerAdvances,
      trade.savedCustomers
    ).sort((a, b) => b.balanceDue - a.balanceDue || a.name.localeCompare(b.name));
  }, [canSeeSales, trade.sales, trade.salesReturns, trade.customerAdvances, trade.savedCustomers]);

  const suppliers = useMemo<SupplierSummary[]>(() => {
    if (!canSeePurchases) return [];
    return buildSupplierSummaries(trade.purchases, trade.savedSuppliers);
  }, [canSeePurchases, trade.purchases, trade.savedSuppliers]);

  const staffList = useMemo<StaffPartyItem[]>(() => {
    if (!canSeeStaff) return [];
    return rawStaff.map((s) => {
      if (!canSeeStaffSalary) return { id: s.id, name: s.name };
      const mine = staffEntries.filter((e) => e.staffId === s.id);
      const earn = mine.filter((e) => e.kind === 'salary' || e.kind === 'work').reduce((a, e) => a + (e.amount || 0), 0);
      const paid = mine.filter((e) => e.kind !== 'salary' && e.kind !== 'work').reduce((a, e) => a + (e.amount || 0), 0);
      return { id: s.id, name: s.name, toPay: Math.round(earn - paid) };
    });
  }, [canSeeStaff, canSeeStaffSalary, rawStaff, staffEntries]);

  const drivers = useMemo<DriverPartyItem[]>(() => {
    if (!canManageRides) return [];
    const map = new Map<string, { uid: string; name: string }>();
    for (const m of teamMembers) {
      if (m.role === 'driver' && m.status === 'active') {
        map.set(m.uid, { uid: m.uid, name: m.displayName || m.email || 'Driver' });
      }
    }
    for (const r of rides) {
      if (r.driverUid && !map.has(r.driverUid)) {
        map.set(r.driverUid, { uid: r.driverUid, name: r.driverName || 'Driver' });
      }
    }
    for (const dp of driverPayments) {
      if (dp.driverUid && !map.has(dp.driverUid)) {
        map.set(dp.driverUid, { uid: dp.driverUid, name: dp.driverName || 'Driver' });
      }
    }
    const list: DriverPartyItem[] = [];
    map.forEach(({ uid, name }) => {
      const due = computeDriverDue(
        rides.filter((r) => r.driverUid === uid),
        driverPayments.filter((dp) => dp.driverUid === uid)
      );
      list.push({ uid, name, due });
    });
    return list.sort((a, b) => b.due - a.due || a.name.localeCompare(b.name));
  }, [canManageRides, teamMembers, rides, driverPayments]);

  const [stack, setStack] = useState<Screen[]>(() => {
    const start = takeCashBankScreen();
    return start ? [{ name: 'home' }, { name: 'money', kind: start === 'receive' ? 'receive' : 'pay' }] : [{ name: 'home' }];
  });
  const [openEntryId, setOpenEntryId] = useState<string | null>(null);
  const today = istTodayISO();
  const screen = stack[stack.length - 1];

  const push = (s: Screen) => setStack((st) => [...st, s]);
  const pop = () => setStack((st) => (st.length > 1 ? st.slice(0, -1) : st));

  const ctx: Ctx = {
    accounts,
    entries,
    customers,
    suppliers,
    staffList,
    drivers,
    staffEntries,
    driverPayments,
    expenseTypes,
    addExpenseType: (name: string) => addExpenseCategory({ uid: realUserUid, name: realUserName || 'User' }, name),
    actor: { uid: realUserUid, name: realUserName || 'User' },
    today,
    toast: showActionToast,
    openEntry: setOpenEntryId,
    goHome: () => setStack([{ name: 'home' }]),
  };

  if (!canManage) return null;
  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  const openEntry = openEntryId ? entries.find((e) => e.id === openEntryId) : undefined;

  return (
    <div className="max-w-lg mx-auto pb-24">
      {error && <ErrorBox message={error} />}
      {screen.name === 'home' && (
        <HomePage
          ctx={ctx}
          onAccount={(id) => push({ name: 'statement', id })}
          onAdd={() => push({ name: 'account' })}
          onMoney={(kind) => push({ name: 'money', kind })}
        />
      )}
      {screen.name === 'statement' && (
        <StatementPage
          ctx={ctx}
          id={screen.id}
          onBack={pop}
          onEdit={() => push({ name: 'account', id: screen.id })}
          onInterest={() => push({ name: 'interest', id: screen.id })}
        />
      )}
      {screen.name === 'money' && <MoneyPage ctx={ctx} kind={screen.kind} onBack={pop} />}
      {screen.name === 'account' && <AccountPage ctx={ctx} id={screen.id} onBack={pop} />}
      {screen.name === 'interest' && <InterestPage ctx={ctx} id={screen.id} onBack={pop} />}
      {openEntry && <EntryDialog ctx={ctx} entry={openEntry} onClose={() => setOpenEntryId(null)} />}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

const HomePage: React.FC<{
  ctx: Ctx;
  onAccount: (id: string) => void;
  onAdd: () => void;
  onMoney: (kind: 'receive' | 'pay') => void;
}> = ({ ctx, onAccount, onAdd, onMoney }) => {
  const { accounts, entries, today } = ctx;
  const bal = (a: CashAccount) => accountBalance(a, entries);
  const sum = (t: CashAccountType) => accounts.filter((a) => a.type === t).reduce((s, a) => s + bal(a), 0);
  const net = accounts.reduce((s, a) => s + bal(a), 0);
  const todayIn = (id: string) => entries.filter((e) => e.accountId === id && e.date === today && e.kind === 'in').reduce((s, e) => s + e.amount, 0);

  const group = (title: string, type: CashAccountType) => {
    const list = accounts.filter((a) => a.type === type);
    if (!list.length) return null;
    return (
      <div className="space-y-2">
        <Label>{title}</Label>
        {list.map((a) => {
          const b = bal(a);
          const td = todayIn(a.id);
          if (a.type === 'od') {
            const used = -b;
            const limit = a.creditLimit || 0;
            const pct = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0;
            return (
              <button key={a.id} type="button" onClick={() => onAccount(a.id)} className="w-full text-left bg-white border border-slate-200 rounded-2xl p-3.5 cursor-pointer">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                    <Landmark className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-semibold text-slate-900 truncate">{a.name}</div>
                    <div className="text-xs text-slate-500 truncate">{a.subtitle}</div>
                  </div>
                  <div className="font-mono font-bold text-sm text-rose-600">{moneyShort(b)}</div>
                </div>
                <div className="h-1.5 rounded-full bg-slate-200 mt-3 overflow-hidden">
                  <div className="h-1.5 rounded-full bg-rose-600" style={{ width: `${pct}%` }} />
                </div>
                <div className="flex justify-between mt-1.5 text-[11px] text-slate-500">
                  <span>Limit {moneyShort(limit)}</span>
                  <span className="text-emerald-700 font-semibold">Available {moneyShort(limit - used)}</span>
                </div>
              </button>
            );
          }
          return (
            <button key={a.id} type="button" onClick={() => onAccount(a.id)} className="w-full text-left bg-white border border-slate-200 rounded-2xl p-3.5 flex items-center gap-3 cursor-pointer">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${a.type === 'cash' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-700'}`}>
                {a.type === 'cash' ? <Wallet className="w-5 h-5" /> : <Landmark className="w-5 h-5" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">{a.name}</div>
                <div className="text-xs text-slate-500 truncate">{a.subtitle}</div>
              </div>
              <div className="text-right">
                <div className={`font-mono font-bold text-sm ${b < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{money(b)}</div>
                {td > 0 && <div className="text-[11px] font-semibold text-emerald-700">Today +{moneyShort(td)}</div>}
              </div>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <h2 className="text-lg font-bold text-slate-900">Cash &amp; Bank</h2>
          <div className="text-xs text-slate-500">All your money accounts</div>
        </div>
        <button type="button" onClick={onAdd} aria-label="Add account" className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center cursor-pointer">
          <Plus className="w-5 h-5" />
        </button>
      </div>

      <div className="bg-slate-900 text-white rounded-2xl p-4">
        <div className="text-[11px] font-bold tracking-wider text-slate-300">NET BALANCE</div>
        <div className="font-mono text-3xl font-bold mt-1">{money(net)}</div>
        <div className="flex gap-2 mt-3.5">
          {(
            [
              ['CASH', sum('cash')],
              ['BANK', sum('bank')],
              ['OD', sum('od')],
            ] as [string, number][]
          ).map(([l, v]) => (
            <div key={l} className="flex-1 bg-white/10 rounded-xl px-2 py-2.5">
              <div className="text-[10px] font-bold tracking-wider text-slate-300">{l}</div>
              <div className="font-mono text-xs font-semibold mt-0.5">{moneyShort(v)}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => onMoney('receive')} className="h-12 rounded-xl bg-emerald-600 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer">
          <ArrowDownToLine className="w-4 h-4" /> Receive
        </button>
        <button type="button" onClick={() => onMoney('pay')} className="h-12 rounded-xl bg-rose-600 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer">
          <ArrowUpFromLine className="w-4 h-4" /> Pay
        </button>
      </div>

      {accounts.length === 0 && (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-6 text-center text-sm text-slate-500">
          No accounts yet. Tap + to add your cash box, a bank account or an OD account.
        </div>
      )}
      {group('CASH', 'cash')}
      {group('BANK ACCOUNTS', 'bank')}
      {group('OD ACCOUNT', 'od')}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Statement
// ---------------------------------------------------------------------------

const StatementPage: React.FC<{ ctx: Ctx; id: string; onBack: () => void; onEdit: () => void; onInterest: () => void }> = ({
  ctx,
  id,
  onBack,
  onEdit,
  onInterest,
}) => {
  const { accounts, entries, today } = ctx;
  const account = accounts.find((a) => a.id === id);
  const months = useMemo(() => (account ? statementMonths(account, entries, today.slice(0, 7)) : []), [account, entries, today]);
  const [month, setMonth] = useState<string>(today.slice(0, 7));
  if (!account) return <PageHeader title="Account not found" onBack={onBack} />;
  const st = buildStatement(account, entries, month);
  const isOd = account.type === 'od';
  const limit = account.creditLimit || 0;
  const cards: [string, string, string][] = isOd
    ? [
        ['LIMIT', moneyShort(limit), ''],
        ['USED', moneyShort(-st.closingBalance), 'text-rose-600'],
        ['AVAILABLE', moneyShort(limit + st.closingBalance), 'text-emerald-700'],
      ]
    : [
        ['IN', moneyShort(st.totalIn), 'text-emerald-700'],
        ['OUT', moneyShort(st.totalOut), 'text-rose-600'],
        ['BALANCE', moneyShort(st.closingBalance), st.closingBalance < 0 ? 'text-rose-600' : ''],
      ];

  return (
    <div className="space-y-3">
      <PageHeader
        title={account.name}
        subtitle={account.subtitle}
        onBack={onBack}
        right={
          <button type="button" onClick={onEdit} aria-label="Edit account" className="w-10 h-10 rounded-xl text-slate-700 hover:bg-slate-100 flex items-center justify-center cursor-pointer">
            <Pencil className="w-5 h-5" />
          </button>
        }
      />
      <select value={month} onChange={(e) => setMonth(e.target.value)} className={`${inputCls} font-semibold`} aria-label="Month">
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
      {isOd && (
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 flex justify-between text-xs font-semibold">
          <span>{account.interestRate}% p.a.</span>
          <span className="text-slate-500">Interest added on {ordinal(account.interestDay || 1)}</span>
        </div>
      )}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-slate-100 text-[10px] tracking-wider text-slate-500">
              <th className="text-left p-2">DATE</th>
              <th className="text-left p-2">DETAIL</th>
              <th className="text-right p-2">IN</th>
              <th className="text-right p-2">OUT</th>
              <th className="text-right p-2">BAL</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-slate-100 cursor-pointer" onClick={onEdit}>
              <td className="p-2" />
              <td className="p-2 font-bold">Opening balance</td>
              <td className="p-2 text-right">–</td>
              <td className="p-2 text-right">–</td>
              <td className="p-2 text-right font-mono font-bold">{moneyShort(st.openingBalance)}</td>
            </tr>
            {st.rows.map(({ entry, balance }) => {
              const mismatch = interestMismatch(account, entries, entry, today);
              return (
                <tr key={entry.id} className="border-t border-slate-100 align-top cursor-pointer" onClick={() => ctx.openEntry(entry.id)}>
                  <td className="p-2">{entry.date.slice(8)}</td>
                  <td className="p-2">
                    <div className="font-bold text-[12px]">
                      {entry.title}
                      {mismatch && (
                        <span role="img" aria-label="Does not match the calculation" className="ml-1">
                          ⚠️
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">{entryLabel(entry)}</div>
                  </td>
                  <td className="p-2 text-right font-mono text-emerald-700">{entry.kind === 'in' ? moneyShort(entry.amount) : '–'}</td>
                  <td className="p-2 text-right font-mono text-rose-600">{entry.kind === 'out' ? moneyShort(entry.amount) : '–'}</td>
                  <td className="p-2 text-right font-mono font-bold">{moneyShort(balance)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex justify-between p-3 bg-slate-100 border-t border-slate-200 text-xs">
          <b>{isOd ? 'Used' : 'Balance'} now</b>
          <b className={`font-mono ${accountBalance(account, entries) < 0 ? 'text-rose-600' : ''}`}>
            {money(isOd ? -accountBalance(account, entries) : accountBalance(account, entries))}
          </b>
        </div>
      </div>
      {isOd && (
        <button type="button" onClick={onInterest} className="w-full h-12 rounded-xl bg-slate-900 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer">
          <Plus className="w-4 h-4" /> Add interest
        </button>
      )}
    </div>
  );
};

const entryLabel = (e: CashEntry): string => {
  const base =
    e.source === 'transfer' ? (e.kind === 'in' ? 'Transfer in' : 'Transfer out') : e.source === 'payment' ? (e.linkType === 'customer_payment' ? 'Customer payment' : e.linkType === 'supplier_payment' ? 'Supplier payment' : e.linkType === 'staff_payment' ? 'Staff payment' : 'Driver payment') : e.source === 'interest' ? monthName(e.interestMonth || '') : e.kind === 'in' ? 'Money in' : 'Money out';
  return e.note ? `${base} · ${e.note}` : base;
};

// ---------------------------------------------------------------------------
// Add / edit account
// ---------------------------------------------------------------------------

const AccountPage: React.FC<{ ctx: Ctx; id?: string; onBack: () => void }> = ({ ctx, id, onBack }) => {
  const existing = id ? ctx.accounts.find((a) => a.id === id) : undefined;
  const [type, setType] = useState<'Bank' | 'Cash' | 'OD'>(existing ? (existing.type === 'od' ? 'OD' : existing.type === 'cash' ? 'Cash' : 'Bank') : 'Bank');
  const [name, setName] = useState(existing?.name || '');
  const [last4, setLast4] = useState('');
  const [open, setOpen] = useState(existing ? String(Math.abs(existing.openingBalance)) : '');
  const [limit, setLimit] = useState(existing?.creditLimit ? String(existing.creditLimit) : '');
  const [rate, setRate] = useState(existing?.interestRate != null ? String(existing.interestRate) : '');
  const [day, setDay] = useState(existing?.interestDay ? String(existing.interestDay) : '1');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const od = type === 'OD';
  const entryCount = existing ? ctx.entries.filter((e) => e.accountId === existing.id).length : 0;

  const save = async () => {
    setErr(null);
    if (!name.trim()) return setErr('Enter an account name');
    const norm = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
    if (ctx.accounts.some((a) => a.id !== existing?.id && norm(a.name) === norm(name))) return setErr('An account with this name already exists. Use a different name.');
    const opening = od ? -Math.abs(toNum(open)) : toNum(open);
    if (!od && opening < 0) return setErr('Opening balance cannot be negative');
    if (od && toNum(limit) <= 0) return setErr('Enter the limit');
    if (od && (toNum(day) < 1 || toNum(day) > 28)) return setErr('Interest day must be between 1 and 28');
    if (od && (toNum(rate) < 0 || toNum(rate) > 100)) return setErr('Interest % must be between 0 and 100');
    const base = {
      name,
      openingBalance: opening,
      ...(od ? { creditLimit: toNum(limit), interestRate: toNum(rate), interestDay: Math.round(toNum(day)) } : {}),
    };
    try {
      setBusy(true);
      if (existing) {
        // The balance must stay valid with the new opening balance / limit
        const draft: CashAccount = { ...existing, ...base };
        const msg = checkAccounts(ctx.accounts.map((a) => (a.id === existing.id ? draft : a)), ctx.entries, [existing.id]);
        if (msg) {
          setBusy(false);
          return setErr(msg);
        }
        await updateCashAccount(existing.id, existing.type, { ...base, subtitle: existing.subtitle });
        ctx.toast('Account updated', undefined, 'success');
      } else {
        const t: CashAccountType = od ? 'od' : type === 'Cash' ? 'cash' : 'bank';
        const sub = (t === 'cash' ? 'Cash' : t === 'od' ? 'Cash credit' : 'Account') + (last4.trim() ? ` · •• ${last4.trim()}` : '');
        await addCashAccount(ctx.actor, { ...base, type: t, subtitle: sub });
        ctx.toast('Account added', undefined, 'success');
      }
      onBack();
    } catch (e) {
      setErr(friendlyCashError(e));
      setBusy(false);
    }
  };

  const removeAccount = async () => {
    if (!existing) return;
    try {
      setBusy(true);
      await deleteCashAccount(existing.id);
      ctx.toast('Account deleted', undefined, 'success');
      ctx.goHome();
    } catch (e) {
      setErr(friendlyCashError(e));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <PageHeader title={existing ? 'Edit account' : 'Add account'} subtitle={existing ? existing.name : od ? 'Overdraft or cash credit' : 'Bank or cash'} onBack={onBack} />
      {!existing && <Seg items={['Bank', 'Cash', 'OD']} value={type} onChange={(v) => setType(v as 'Bank' | 'Cash' | 'OD')} />}
      <label className="block">
        <span className="block text-[11px] font-bold text-slate-600 mb-1">Account name</span>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={type === 'Cash' ? 'Shop cash' : 'HDFC Current'} />
      </label>
      {!existing && type !== 'Cash' && (
        <label className="block">
          <span className="block text-[11px] font-bold text-slate-600 mb-1">Last 4 digits of account no.</span>
          <input className={`${inputCls} font-mono`} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" placeholder="4521" />
        </label>
      )}
      <label className="block">
        <span className="block text-[11px] font-bold text-slate-600 mb-1">{od ? 'Opening used amount' : 'Opening balance'}</span>
        <input className={`${inputCls} font-mono`} value={open} onChange={(e) => setOpen(e.target.value)} inputMode="decimal" placeholder="0" />
      </label>
      {od && (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="block text-[11px] font-bold text-slate-600 mb-1">Limit</span>
              <input className={`${inputCls} font-mono`} value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" placeholder="10,00,000" />
            </label>
            <label className="block">
              <span className="block text-[11px] font-bold text-slate-600 mb-1">Interest % p.a.</span>
              <input className={`${inputCls} font-mono`} value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" placeholder="8.6" />
            </label>
          </div>
          <label className="block">
            <span className="block text-[11px] font-bold text-slate-600 mb-1">Interest added on day</span>
            <input className={`${inputCls} font-mono`} value={day} onChange={(e) => setDay(e.target.value)} inputMode="numeric" placeholder="1" />
          </label>
        </>
      )}
      <ErrorBox message={err} />
      <button type="button" disabled={busy} onClick={save} className="w-full h-12 rounded-xl bg-slate-900 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50">
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
        {existing ? 'Save changes' : 'Save account'}
      </button>
      {existing &&
        (entryCount > 0 ? (
          <div className="text-xs text-slate-500 text-center">This account has {entryCount} {entryCount === 1 ? 'entry' : 'entries'}, so it cannot be deleted. Delete its entries first.</div>
        ) : confirmDel ? (
          <div className="border border-rose-200 bg-rose-50 rounded-xl p-3 space-y-2.5">
            <div className="font-bold text-sm text-slate-900">Delete {existing.name}?</div>
            <div className="text-xs text-rose-800">This cannot be undone.</div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setConfirmDel(false)} className="h-11 rounded-xl bg-white border border-slate-300 text-sm font-semibold cursor-pointer">
                Cancel
              </button>
              <button type="button" disabled={busy} onClick={removeAccount} className="h-11 rounded-xl bg-rose-600 text-white text-sm font-bold cursor-pointer disabled:opacity-50">
                Delete
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmDel(true)} className="w-full h-12 rounded-xl bg-white border border-rose-200 text-rose-600 font-bold text-sm cursor-pointer">
            Delete account
          </button>
        ))}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Receive / Pay
// ---------------------------------------------------------------------------

type Party =
  | { kind: 'customer'; key: string; name: string }
  | { kind: 'supplier'; key: string; name: string }
  | { kind: 'staff'; id: string; name: string }
  | { kind: 'driver'; id: string; name: string }
  | { kind: 'account'; id: string; name: string }
  | { kind: 'expense'; id: string; name: string }
  | { kind: 'name'; name: string };

const supBillTime = (p: Purchase) => {
  const d = (p.receipts || []).find((r) => r.billDate)?.billDate || p.createdAt;
  const t = new Date(d && d.length === 10 ? `${d}T12:00:00` : d).getTime();
  return isNaN(t) ? 0 : t;
};

const ROLE_TAG: Record<Exclude<Party['kind'], 'name'>, { label: string; cls: string }> = {
  customer: { label: 'Customer', cls: 'bg-indigo-50 text-indigo-700' },
  supplier: { label: 'Supplier', cls: 'bg-amber-50 text-amber-800' },
  staff: { label: 'Staff', cls: 'bg-violet-50 text-violet-700' },
  driver: { label: 'Driver', cls: 'bg-sky-50 text-sky-700' },
  account: { label: 'Account', cls: 'bg-slate-100 text-slate-600' },
  expense: { label: 'Expense', cls: 'bg-rose-50 text-rose-700' },
};

const PartyPicker: React.FC<{ ctx: Ctx; onPick: (p: Party) => void; onClose: () => void }> = ({ ctx, onPick, onClose }) => {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const qTrim = q.trim();
  const queryLower = qTrim.toLowerCase();
  const matches = (name: string, extra?: string) =>
    !queryLower || name.toLowerCase().includes(queryLower) || Boolean(extra && extra.toLowerCase().includes(queryLower));

  const customerItems = ctx.customers.filter((c) => matches(c.name, c.phone));
  const supplierItems = ctx.suppliers.filter((s) => matches(s.name, s.phone));
  const staffItems = ctx.staffList.filter((s) => matches(s.name));
  const driverItems = ctx.drivers.filter((d) => matches(d.name));
  const accountItems = ctx.accounts.filter((a) => matches(a.name));
  const expenseItems = ctx.expenseTypes.filter((t) => matches(t.name));
  const thisMonth = ctx.today.slice(0, 7);
  const monthNet = (id: string) =>
    ctx.entries
      .filter((e) => e.expenseId === id && e.date.startsWith(thisMonth))
      .reduce((n, e) => n + (e.kind === 'out' ? e.amount : -e.amount), 0);
  const [newTypeOpen, setNewTypeOpen] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeErr, setNewTypeErr] = useState<string | null>(null);
  const [newTypeBusy, setNewTypeBusy] = useState(false);
  const addType = async () => {
    if (newTypeBusy) return;
    const problem = checkNewExpenseName(newTypeName, ctx.expenseTypes);
    if (problem) return setNewTypeErr(problem);
    setNewTypeBusy(true);
    try {
      const t = await ctx.addExpenseType(newTypeName);
      onPick({ kind: 'expense', id: t.id, name: t.name });
    } catch (e) {
      setNewTypeErr(friendlyCashError(e));
      setNewTypeBusy(false);
    }
  };

  const exact =
    Boolean(queryLower) &&
    (customerItems.some((c) => c.name.trim().toLowerCase() === queryLower) ||
      supplierItems.some((s) => s.name.trim().toLowerCase() === queryLower) ||
      staffItems.some((s) => s.name.trim().toLowerCase() === queryLower) ||
      driverItems.some((d) => d.name.trim().toLowerCase() === queryLower) ||
      accountItems.some((a) => a.name.trim().toLowerCase() === queryLower) ||
      expenseItems.some((t) => t.name.trim().toLowerCase() === queryLower));

  const totalMatches =
    customerItems.length + supplierItems.length + staffItems.length + driverItems.length + accountItems.length + expenseItems.length;

  const GroupHeader: React.FC<{ title: string }> = ({ title }) => (
    <div className="px-1 pt-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
      {title}
    </div>
  );

  const RoleBadge: React.FC<{ kind: Exclude<Party['kind'], 'name'> }> = ({ kind }) => {
    const tag = ROLE_TAG[kind];
    return (
      <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${tag.cls}`}>
        {tag.label}
      </span>
    );
  };

  return (
    <CenterDialog title="Select party" onClose={onClose}>
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
        <input
          ref={ref}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search party or type a name"
          className={`${inputCls} pl-9`}
          autoComplete="off"
        />
      </div>
      <div className="max-h-[55vh] overflow-y-auto -mx-1">
        {qTrim && !exact && (
          <button
            type="button"
            onClick={() => onPick({ kind: 'name', name: qTrim })}
            className="w-full text-left px-1 py-3 border-t border-slate-100 cursor-pointer"
          >
            <div className="text-sm font-semibold text-slate-900">Use “{qTrim}”</div>
            <div className="text-xs text-slate-500">Other name</div>
          </button>
        )}

        {(expenseItems.length > 0 || !qTrim) && (
          <div>
            <GroupHeader title="Expenses" />
            {expenseItems.map((t) => {
              const net = monthNet(t.id);
              return (
                <button
                  key={`exp-${t.id}`}
                  type="button"
                  onClick={() => onPick({ kind: 'expense', id: t.id, name: t.name })}
                  className="w-full text-left px-1 py-2.5 border-t border-slate-100 flex items-center gap-2 cursor-pointer hover:bg-slate-50"
                >
                  <span className="flex-1 min-w-0 flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-slate-900 truncate">{t.name}</span>
                    <RoleBadge kind="expense" />
                  </span>
                  {Math.abs(net) > 0.009 && (
                    <span className="font-mono text-xs font-semibold shrink-0 whitespace-nowrap text-slate-500">
                      {moneyShort(net)} this month
                    </span>
                  )}
                </button>
              );
            })}
            {newTypeOpen ? (
              <div className="px-1 py-2.5 border-t border-slate-100 space-y-2">
                <input
                  value={newTypeName}
                  onChange={(e) => {
                    setNewTypeName(e.target.value);
                    setNewTypeErr(null);
                  }}
                  placeholder="New expense type, e.g. Repairs"
                  aria-label="New expense type"
                  maxLength={60}
                  autoFocus
                  className={inputCls}
                />
                <ErrorBox message={newTypeErr} />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setNewTypeOpen(false);
                      setNewTypeErr(null);
                    }}
                    className="flex-1 h-10 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={newTypeBusy}
                    onClick={addType}
                    className="flex-1 h-10 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {newTypeBusy && <Loader2 className="w-4 h-4 animate-spin" />}Add
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setNewTypeName(qTrim && !exact ? qTrim : '');
                  setNewTypeOpen(true);
                }}
                className="w-full text-left px-1 py-3 border-t border-slate-100 flex items-center gap-2 text-sm font-bold text-indigo-700 cursor-pointer"
              >
                <Plus className="w-4 h-4" /> New expense type
              </button>
            )}
          </div>
        )}

        {customerItems.length > 0 && (
          <div>
            <GroupHeader title="Customers" />
            {customerItems.map((c) => (
              <button
                key={`cust-${c.key}`}
                type="button"
                onClick={() => onPick({ kind: 'customer', key: c.key, name: c.name })}
                className="w-full text-left px-1 py-2.5 border-t border-slate-100 flex items-center gap-2 cursor-pointer hover:bg-slate-50"
              >
                <span className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-slate-900 truncate">{c.name}</span>
                  <RoleBadge kind="customer" />
                </span>
                <span
                  className={`font-mono text-xs font-semibold shrink-0 whitespace-nowrap ${
                    c.balanceDue > 0.009 ? 'text-rose-600' : c.balanceDue < -0.009 ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  {c.balanceDue > 0.009
                    ? `due ${moneyShort(c.balanceDue)}`
                    : c.balanceDue < -0.009
                    ? `adv ${moneyShort(-c.balanceDue)}`
                    : 'Settled'}
                </span>
              </button>
            ))}
          </div>
        )}

        {supplierItems.length > 0 && (
          <div>
            <GroupHeader title="Suppliers" />
            {supplierItems.map((s) => (
              <button
                key={`sup-${s.key}`}
                type="button"
                onClick={() => onPick({ kind: 'supplier', key: s.key, name: s.name })}
                className="w-full text-left px-1 py-2.5 border-t border-slate-100 flex items-center gap-2 cursor-pointer hover:bg-slate-50"
              >
                <span className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-slate-900 truncate">{s.name}</span>
                  <RoleBadge kind="supplier" />
                </span>
                <span
                  className={`font-mono text-xs font-semibold shrink-0 whitespace-nowrap ${
                    s.balanceToPay > 0.009 ? 'text-rose-600' : 'text-slate-400'
                  }`}
                >
                  {s.balanceToPay > 0.009 ? `due ${moneyShort(s.balanceToPay)}` : 'Settled'}
                </span>
              </button>
            ))}
          </div>
        )}

        {staffItems.length > 0 && (
          <div>
            <GroupHeader title="Staff" />
            {staffItems.map((s) => (
              <button
                key={`staff-${s.id}`}
                type="button"
                onClick={() => onPick({ kind: 'staff', id: s.id, name: s.name })}
                className="w-full text-left px-1 py-2.5 border-t border-slate-100 flex items-center gap-2 cursor-pointer hover:bg-slate-50"
              >
                <span className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-slate-900 truncate">{s.name}</span>
                  <RoleBadge kind="staff" />
                </span>
                {s.toPay !== undefined && (
                  <span
                    className={`font-mono text-xs font-semibold shrink-0 whitespace-nowrap ${
                      s.toPay > 0 ? 'text-rose-600' : s.toPay < 0 ? 'text-amber-700' : 'text-slate-400'
                    }`}
                  >
                    {s.toPay > 0
                      ? `to pay ${moneyShort(s.toPay)}`
                      : s.toPay < 0
                      ? `adv ${moneyShort(-s.toPay)}`
                      : 'Settled'}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {driverItems.length > 0 && (
          <div>
            <GroupHeader title="Drivers" />
            {driverItems.map((d) => (
              <button
                key={`drv-${d.uid}`}
                type="button"
                onClick={() => onPick({ kind: 'driver', id: d.uid, name: d.name })}
                className="w-full text-left px-1 py-2.5 border-t border-slate-100 flex items-center gap-2 cursor-pointer hover:bg-slate-50"
              >
                <span className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="text-sm font-semibold text-slate-900 truncate">{d.name}</span>
                  <RoleBadge kind="driver" />
                </span>
                <span
                  className={`font-mono text-xs font-semibold shrink-0 whitespace-nowrap ${
                    d.due > 0 ? 'text-rose-600' : 'text-slate-400'
                  }`}
                >
                  {d.due > 0 ? `due ${moneyShort(d.due)}` : 'Settled'}
                </span>
              </button>
            ))}
          </div>
        )}

        {accountItems.length > 0 && (
          <div>
            <GroupHeader title="My accounts" />
            {accountItems.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => onPick({ kind: 'account', id: a.id, name: a.name })}
                className="w-full text-left px-1 py-2.5 border-t border-slate-100 flex items-center gap-2 cursor-pointer hover:bg-slate-50"
              >
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm font-semibold text-slate-900 truncate">{a.name}</span>
                    <RoleBadge kind="account" />
                  </span>
                  <span className="block text-[11px] text-slate-500">{typeLabel(a.type)}</span>
                </span>
                <span className="font-mono text-xs font-semibold text-slate-500 shrink-0 whitespace-nowrap">
                  bal {moneyShort(accountBalance(a, ctx.entries))}
                </span>
              </button>
            ))}
          </div>
        )}

        {totalMatches === 0 && !qTrim && (
          <div className="text-sm text-slate-500 py-4">No parties or accounts yet</div>
        )}
      </div>
    </CenterDialog>
  );
};

const MoneyPage: React.FC<{ ctx: Ctx; kind: 'receive' | 'pay'; onBack: () => void }> = ({ ctx, kind, onBack }) => {
  const { accounts, entries, today } = ctx;
  const { permissions } = useAuth();
  const trade = useTrade();
  const rec = kind === 'receive';
  const [date, setDate] = useState(today);
  const [mode, setMode] = useState<'Cash' | 'Bank'>('Cash');
  const [party, setParty] = useState<Party | null>(null);
  const [accountId, setAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const modeAccounts = accounts.filter((a) => (mode === 'Cash' ? isCashType(a) : !isCashType(a)));
  const chosen = modeAccounts.find((a) => a.id === accountId) || modeAccounts[0];

  const dayList = entries.filter((e) => {
    const a = accounts.find((x) => x.id === e.accountId);
    if (!a || e.date !== date || e.source === 'interest') return false;
    if (e.kind !== (rec ? 'in' : 'out')) return false;
    return mode === 'Cash' ? isCashType(a) : !isCashType(a);
  });
  const dayTotal = dayList.reduce((s, e) => s + e.amount, 0);
  const amt = toNum(amount);

  const save = async () => {
    if (busy || busyRef.current) return;
    setErr(null);
    if (!party) return setErr('Choose a party');
    if (amt <= 0) return setErr('Enter an amount');
    if (!chosen) return setErr('Choose an account');
    if (party.kind === 'account' && party.id === chosen.id) return setErr('Choose a different account');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setErr('No internet connection — nothing was saved. Please try again.');
    }

    const isPayDriver = !rec && party.kind === 'driver';
    const saveAmt = isPayDriver ? Math.round(amt) : round2(amt);
    if (isPayDriver) {
      if (!(saveAmt > 0)) return setErr('Enter an amount more than ₹0');
      if (Math.abs(amt - saveAmt) > 0.001) return setErr('Driver payments must be in whole rupees.');
    }

    const stub = (accountId2: string, k: 'in' | 'out'): CashEntry => ({
      id: 'new-' + accountId2 + k,
      accountId: accountId2,
      date,
      kind: k,
      amount: saveAmt,
      title: '',
      note: '',
      source: 'manual',
      createdByUid: '',
      createdByName: '',
      createdAt: null,
    });
    const proposed = [...entries];
    const touched: string[] = [chosen.id];
    if (party.kind === 'account') {
      const from = rec ? party.id : chosen.id;
      const to = rec ? chosen.id : party.id;
      proposed.push(stub(from, 'out'), stub(to, 'in'));
      touched.push(from, to);
    } else {
      proposed.push(stub(chosen.id, rec ? 'in' : 'out'));
    }
    const msg = checkAccounts(accounts, proposed, touched);
    if (msg) return setErr(msg);

    const payMode = isCashType(chosen) ? 'cash' : 'bank';

    const finishWithCashEntry = async (
      entryData: {
        kind: 'in' | 'out';
        title: string;
        note?: string;
        source?: 'manual' | 'payment';
        linkType?: 'customer_payment' | 'supplier_payment' | 'staff_payment' | 'driver_payment';
        linkId?: string;
      },
      savedPaymentFirst: boolean
    ) => {
      try {
        await addCashEntries(ctx.actor, [
          {
            accountId: chosen.id,
            date,
            kind: entryData.kind,
            amount: saveAmt,
            title: entryData.title,
            note: entryData.note || '',
            source: entryData.source,
            linkType: entryData.linkType,
            linkId: entryData.linkId,
          },
        ]);
      } catch (cbErr) {
        if (savedPaymentFirst) {
          setErr('Saved, but not added to Cash & Bank');
          ctx.toast('Saved, but not added to Cash & Bank', friendlyCashError(cbErr), 'error');
          setParty(null);
          setAmount('');
          return false;
        }
        throw cbErr;
      }
      return true;
    };

    try {
      busyRef.current = true;
      setBusy(true);

      if (party.kind === 'account') {
        const from = accounts.find((a) => a.id === (rec ? party.id : chosen.id));
        const to = accounts.find((a) => a.id === (rec ? chosen.id : party.id));
        if (!from || !to) throw new Error('Account not found');
        await addCashTransfers(ctx.actor, [
          { fromId: from.id, fromName: from.name, toId: to.id, toName: to.name, amount: saveAmt, date },
        ]);
      } else if (rec && party.kind === 'customer') {
        if (!permissions.canRecordPayments) {
          throw new Error('Your role is not allowed to record payments.');
        }
        if (!trade.tradeFullyLoaded) {
          throw new Error('Still loading customer bills — please try again.');
        }
        const customer = ctx.customers.find((c) => c.key === party.key);
        if (!customer) throw new Error('Customer not found.');
        const linkId = newId();
        await trade.recordBatchCustomerPayments({
          date,
          groups: [
            {
              savedCustomerId: customer.savedCustomerId,
              partyKey: customer.key,
              partyName: customer.name,
              partyPhone: customer.phone || undefined,
              unpaidSaleIds: customer.unpaidBills.map((b) => b.id),
              balanceDueBefore: customer.balanceDue,
              lines: [{ id: linkId, mode: payMode, amount: saveAmt }],
            },
          ],
        });
        const ok = await finishWithCashEntry(
          {
            kind: 'in',
            title: customer.name,
            source: 'payment',
            linkType: 'customer_payment',
            linkId,
          },
          true
        );
        if (!ok) return;
      } else if (!rec && party.kind === 'supplier') {
        if (!permissions.canRecordPurchasePayments) {
          throw new Error('Your role is not allowed to record supplier payments.');
        }
        const s = ctx.suppliers.find((x) => x.key === party.key);
        if (!s) throw new Error('Supplier not found.');
        if (saveAmt > s.balanceToPay + 0.009) {
          throw new Error(`${s.name}: only ${moneyShort(s.balanceToPay)} is due.`);
        }
        const linkId = newId();
        let left = saveAmt;
        const openingPay = round2(Math.min(left, Math.max(0, -s.openingDue)));
        if (openingPay > 0.009) {
          await trade.saveSupplier({
            docId: s.savedId,
            details: { name: s.name, phone: s.phone, address: s.address, gstin: s.gstin },
            openingDue: round2(s.openingDue + openingPay),
          });
          left = round2(left - openingPay);
        }
        const unpaid = trade.purchases
          .filter((po) => s.purchaseIds.includes(po.id) && po.status !== 'cancelled' && moneyPosition(po).balance > 0.009)
          .sort((a, b) => supBillTime(a) - supBillTime(b));
        for (const po of unpaid) {
          if (left <= 0.009) break;
          const pay = round2(Math.min(left, moneyPosition(po).balance));
          await trade.recordPurchasePayment(po.id, { amount: pay, date, mode: payMode, groupId: linkId });
          left = round2(left - pay);
        }
        const ok = await finishWithCashEntry(
          {
            kind: 'out',
            title: s.name,
            source: 'payment',
            linkType: 'supplier_payment',
            linkId,
          },
          true
        );
        if (!ok) return;
      } else if (!rec && party.kind === 'staff') {
        if (!(permissions as any).canPayStaffSalary) {
          throw new Error('Your role is not allowed to pay staff salary.');
        }
        const staffRef = doc(collection(db, 'staff_entries'));
        await setDoc(
          staffRef,
          removeUndefinedFields({
            id: staffRef.id,
            staffId: party.id,
            kind: 'payment',
            amount: saveAmt,
            date,
            mode: payMode,
            createdAt: new Date().toISOString(),
            createdBy: ctx.actor.uid || undefined,
            createdByName: ctx.actor.name || undefined,
          })
        );
        const ok = await finishWithCashEntry(
          {
            kind: 'out',
            title: party.name,
            note: 'Salary paid',
            source: 'payment',
            linkType: 'staff_payment',
            linkId: staffRef.id,
          },
          true
        );
        if (!ok) return;
      } else if (!rec && party.kind === 'driver') {
        if (!permissions.canManageRides) {
          throw new Error('Your role is not allowed to pay drivers.');
        }
        const month = date.slice(0, 7);
        const savedDriverPayId = await recordDriverPayment({
          driverUid: party.id,
          driverName: party.name,
          type: 'payment',
          amount: saveAmt,
          mode: payMode,
          date,
          month,
          note: '',
          actor: ctx.actor,
        });
        const ok = await finishWithCashEntry(
          {
            kind: 'out',
            title: party.name,
            note: `Rides ${fmtMonthLongYear(month)}`,
            source: 'payment',
            linkType: 'driver_payment',
            linkId: savedDriverPayId,
          },
          true
        );
        if (!ok) return;
      } else if (party.kind === 'expense') {
        await addCashEntries(ctx.actor, [
          {
            accountId: chosen.id,
            date,
            kind: rec ? 'in' : 'out',
            amount: saveAmt,
            title: party.name,
            note: note.trim().slice(0, 300),
            expenseId: party.id,
          },
        ]);
      } else {
        await addCashEntries(ctx.actor, [
          { accountId: chosen.id, date, kind: rec ? 'in' : 'out', amount: saveAmt, title: party.name },
        ]);
      }

      ctx.toast(rec ? 'Received' : 'Paid', moneyShort(saveAmt), 'success');
      setParty(null);
      setAmount('');
      setNote('');
    } catch (e) {
      setErr(friendlyCashError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <PageHeader
        title={rec ? 'Receive' : 'Pay'}
        subtitle={rec ? 'Money coming in' : 'Money going out'}
        onBack={onBack}
        right={<DateButton value={date} max={today} onChange={setDate} />}
      />
      <Seg items={['Cash', 'Bank']} value={mode} onChange={(v) => { setMode(v as 'Cash' | 'Bank'); setAccountId(''); }} />
      <div className="flex items-baseline justify-between pt-1">
        <Label>
          {rec ? 'Received' : 'Paid'} · {fmtMonthDay(date)} · {mode}
        </Label>
        <div className={`font-mono text-[13px] font-bold ${rec ? 'text-emerald-700' : 'text-rose-600'}`}>{moneyShort(dayTotal)}</div>
      </div>
      {dayList.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-3.5 text-[13px] text-slate-500">
          No {mode.toLowerCase()} {rec ? 'receipts' : 'payments'} on this date
        </div>
      ) : (
        <div className="space-y-1.5">
          {dayList.map((e) => (
            <button key={e.id} type="button" onClick={() => ctx.openEntry(e.id)} className="w-full text-left bg-white border border-slate-200 rounded-xl px-3 py-2 cursor-pointer">
              <div className="text-sm font-semibold text-slate-900 truncate">
                {e.title}
                {e.source === 'transfer' && <span className="text-xs font-medium text-slate-500"> · Transfer</span>}
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-slate-500 truncate">
                  {accounts.find((a) => a.id === e.accountId)?.name}
                  {e.note ? ` · ${e.note}` : ''}
                </span>
                <span className={`font-mono font-bold text-[15px] ${rec ? 'text-emerald-700' : 'text-rose-600'}`}>{moneyShort(e.amount)}</span>
              </div>
            </button>
          ))}
        </div>
      )}
      <div className="pt-2">
        <Label>New entry</Label>
      </div>
      <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2.5">
        <button
          type="button"
          onClick={() => setPicking(true)}
          className={`${inputCls} flex items-center justify-between gap-2 text-left font-semibold cursor-pointer`}
          aria-label="Party"
        >
          <span className="flex-1 min-w-0 flex items-center gap-1.5">
            <span className={`truncate ${party ? '' : 'text-slate-400'}`}>{party ? party.name : 'Select party…'}</span>
            {party && party.kind !== 'name' && (
              <span className={`shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${ROLE_TAG[party.kind].cls}`}>
                {ROLE_TAG[party.kind].label}
              </span>
            )}
          </span>
          <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
        </button>
        <div className="flex gap-2.5">
          <select value={chosen?.id || ''} onChange={(e) => setAccountId(e.target.value)} className={`${inputCls} basis-2/5 min-w-0 text-[13px]`} aria-label="Account">
            {modeAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="₹ Amount"
            aria-label="Amount"
            className={`${inputCls} flex-1 min-w-0 font-mono font-bold text-lg`}
          />
        </div>
        {party?.kind === 'expense' && (
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note (optional)"
            aria-label="Note"
            maxLength={300}
            className={inputCls}
          />
        )}
      </div>
      <ErrorBox message={err} />
      <button
        type="button"
        disabled={busy}
        onClick={save}
        className={`w-full h-12 rounded-xl text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${rec ? 'bg-emerald-600' : 'bg-rose-600'}`}
      >
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}
        {amt > 0 ? `Save · ${moneyShort(amt)}` : 'Save'}
      </button>
      {picking && (
        <PartyPicker
          ctx={ctx}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setParty(p);
            setPicking(false);
          }}
        />
      )}
    </div>
  );
};

const fmtMonthDay = (iso: string): string => fmtDayMonYear(iso).replace(/ \d{4}$/, '');

// ---------------------------------------------------------------------------
// Entry popup: edit in place, Save only after a change, delete with confirmation
// ---------------------------------------------------------------------------

const EntryDialog: React.FC<{ ctx: Ctx; entry: CashEntry; onClose: () => void }> = ({ ctx, entry, onClose }) => {
  const { accounts, entries, today } = ctx;
  const account = accounts.find((a) => a.id === entry.accountId);
  const partner = entry.transferId ? entries.find((e) => e.transferId === entry.transferId && e.id !== entry.id) : undefined;
  const [amount, setAmount] = useState(String(entry.amount));
  const [date, setDate] = useState(entry.date);
  const [note, setNote] = useState(entry.note || '');
  const [accountId, setAccountId] = useState(entry.accountId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const changed = toNum(amount) !== entry.amount || date !== entry.date || note.trim() !== (entry.note || '') || (!entry.transferId && accountId !== entry.accountId);
  const mismatch = account ? interestMismatch(account, entries, entry, today) : null;
  const links = usePaymentLinks({
    staffEntries: ctx.staffEntries,
    driverPayments: ctx.driverPayments,
    cashEntries: ctx.entries,
  });
  const link = links.find(entry);

  const save = async () => {
    if (busy || busyRef.current) return;
    setErr(null);
    const amt = toNum(amount);
    if (amt <= 0) return setErr('Enter an amount');
    const touched = [entry.accountId, accountId, ...(partner ? [partner.accountId] : [])];
    const proposed = entries.map((e) => {
      if (e.id === entry.id) return { ...e, amount: amt, date, accountId: entry.transferId ? e.accountId : accountId };
      if (partner && e.id === partner.id) return { ...e, amount: amt, date };
      return e;
    });
    const msg = checkAccounts(accounts, proposed, touched);
    if (msg) return setErr(msg);
    try {
      busyRef.current = true;
      setBusy(true);
      // Change the real payment first, so a payment that is locked or cannot change leaves this entry as it was
      const accountChanged = !entry.transferId && accountId !== entry.accountId;
      const nextAcct = accountChanged ? accounts.find((a) => a.id === accountId) : undefined;
      const nextMode = nextAcct ? (nextAcct.type === 'cash' ? ('cash' as const) : ('bank' as const)) : undefined;
      if (link && (date !== entry.date || amt !== entry.amount || nextMode)) {
        await links.applyEdit(link, { date, amount: amt, mode: nextMode });
      }
      await updateCashEntry(entry, { amount: amt, date, note, accountId }, partner);
      ctx.toast(link ? 'Entry and payment updated' : 'Entry updated', undefined, 'success');
      onClose();
    } catch (e) {
      setErr(friendlyCashError(e));
      busyRef.current = false;
      setBusy(false);
    }
  };

  const remove = async () => {
    if (busy || busyRef.current) return;
    setErr(null);
    const gone = new Set([entry.id, ...(partner ? [partner.id] : [])]);
    const msg = checkAccounts(accounts, entries.filter((e) => !gone.has(e.id)), [entry.accountId, ...(partner ? [partner.accountId] : [])]);
    if (msg) return setErr(msg);
    if (link && !link.canDelete) return setErr('This entry does not match the linked payment total, so it cannot be deleted here. Change it from the party screen.');
    try {
      busyRef.current = true;
      setBusy(true);
      if (link) await links.applyDelete(link);
      await deleteCashEntry(entry, partner);
      ctx.toast(link ? 'Entry and payment deleted' : 'Entry deleted', undefined, 'success');
      onClose();
    } catch (e) {
      setErr(friendlyCashError(e));
      busyRef.current = false;
      setBusy(false);
    }
  };

  const deleteConfirmHint = partner
    ? 'Both sides of the transfer will be removed.'
    : link
    ? link.kind === 'customer'
      ? 'The linked customer payment will be removed too, so the amount the customer owes goes back up.'
      : link.kind === 'supplier'
      ? 'The linked supplier payment will be removed too, so the amount due to the supplier goes back up.'
      : link.kind === 'staff'
      ? 'The linked staff payment will be removed too.'
      : 'The linked driver payment will be removed too, so the amount due to the driver goes back up.'
    : 'The account balance will change.';

  return (
    <CenterDialog title={entry.kind === 'in' ? 'Money in' : 'Money out'} subtitle={entry.title} onClose={onClose}>
      <div className="text-xs text-slate-500 -mt-2">{entryLabel(entry)}</div>
      {mismatch && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-2.5 text-[13px]">
          <span role="img" aria-label="Warning">⚠️</span> Bank charged {money(entry.amount)}, app calculated {money(mismatch.calculated)} · difference{' '}
          {mismatch.difference > 0 ? '+' : '-'}
          {money(Math.abs(mismatch.difference))}
        </div>
      )}
      <label className="block">
        <span className="block text-[11px] font-bold text-slate-600 mb-1">Amount</span>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} disabled={!!link && !link.canChangeAmount} inputMode="decimal" className={`${inputCls} font-mono font-bold text-lg disabled:bg-slate-100 disabled:text-slate-500`} />
        {link && !link.canChangeAmount && (
          <span className="block text-[11px] text-slate-500 mt-1">
            {link.amountBlockedReason || "Amount can't be changed here because this payment covers multiple records."}
          </span>
        )}
      </label>
      <div className="grid grid-cols-2 gap-2.5">
        <label className="block">
          <span className="block text-[11px] font-bold text-slate-600 mb-1">Date</span>
          <input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} className={inputCls} />
        </label>
        <label className="block">
          <span className="block text-[11px] font-bold text-slate-600 mb-1">Note</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </label>
      </div>
      {entry.transferId ? (
        <div className="text-xs text-slate-500">
          {entry.kind === 'out' ? 'To' : 'From'} {partner ? accounts.find((a) => a.id === partner.accountId)?.name : entry.title} · {account?.name}
        </div>
      ) : (
        <label className="block">
          <span className="block text-[11px] font-bold text-slate-600 mb-1">Account</span>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <ErrorBox message={err} />
      {changed && (
        <button type="button" disabled={busy} onClick={save} className="w-full h-12 rounded-xl bg-emerald-600 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50">
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          Save changes
        </button>
      )}
      {confirmDelete ? (
        <div className="border border-rose-200 bg-rose-50 rounded-xl p-3 space-y-2.5">
          <div className="font-bold text-sm text-slate-900">Delete this entry?</div>
          <div className="text-xs text-rose-800">{deleteConfirmHint}</div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setConfirmDelete(false)} className="h-11 rounded-xl bg-white border border-slate-300 text-sm font-semibold cursor-pointer">
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={remove} className="h-11 rounded-xl bg-rose-600 text-white text-sm font-bold cursor-pointer disabled:opacity-50">
              Delete
            </button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirmDelete(true)} className="w-full h-12 rounded-xl bg-white border border-rose-200 text-rose-600 font-bold text-sm cursor-pointer">
          Delete entry
        </button>
      )}
    </CenterDialog>
  );
};

// ---------------------------------------------------------------------------
// OD interest: calculate -> review -> confirm -> add
// ---------------------------------------------------------------------------

const InterestPage: React.FC<{ ctx: Ctx; id: string; onBack: () => void }> = ({ ctx, id, onBack }) => {
  const { accounts, entries, today } = ctx;
  const account = accounts.find((a) => a.id === id);
  const months = useMemo(() => {
    const out: string[] = [];
    let [y, m] = today.slice(0, 7).split('-').map(Number);
    for (let i = 0; i < 12; i++) {
      out.push(`${y}-${String(m).padStart(2, '0')}`);
      m -= 1;
      if (m === 0) {
        m = 12;
        y -= 1;
      }
    }
    return out;
  }, [today]);
  // Default to the last full month: the period that ended on the interest day
  const defaultMonth = months[1] || months[0];
  const [month, setMonth] = useState(defaultMonth);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const calc = useMemo(() => (account ? calculateOdInterest(account, entries, month, today) : { amount: 0, days: 0 }), [account, entries, month, today]);

  // Fill the suggestion whenever the month changes
  useEffect(() => {
    if (!account) return;
    setAmount(String(calc.amount));
    const d = nextMonthFirst(month, account.interestDay || 1);
    setDate(d <= today ? d : today);
  }, [month, calc.amount]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!account) return <PageHeader title="Account not found" onBack={onBack} />;
  const amt = toNum(amount);
  const used = -accountBalance(account, entries);
  const period = interestPeriod(account, month);
  const already = entries.some((e) => e.accountId === account.id && e.source === 'interest' && e.interestMonth === month);
  const diff = Math.round((amt - calc.amount) * 100) / 100;

  const review = () => {
    setErr(null);
    if (amt <= 0) return setErr('Enter the interest amount');
    if (used + amt > (account.creditLimit || 0)) return setErr('This takes the OD over its limit');
    setReviewing(true);
  };

  const confirm = async () => {
    try {
      setBusy(true);
      await addCashEntries(ctx.actor, [
        { accountId: account.id, date: date || today, kind: 'out', amount: amt, title: 'Interest', source: 'interest', interestMonth: month },
      ]);
      ctx.toast('Interest added', moneyShort(amt), 'success');
      onBack();
    } catch (e) {
      setReviewing(false);
      setErr(friendlyCashError(e));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <PageHeader title="Add interest" subtitle={`${account.name} · ${account.interestRate}% p.a.`} onBack={onBack} />
      <label className="block">
        <span className="block text-[11px] font-bold text-slate-600 mb-1">Month</span>
        <select value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls}>
          {months.map((m) => (
            <option key={m} value={m}>
              {fmtMonthLongYear(m)}
            </option>
          ))}
        </select>
      </label>
      <div className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 flex justify-between items-baseline">
        <span className="text-xs text-slate-500">
          Calculated · {calc.days} days · {fmtDayMonYear(period.start).replace(/ \d{4}$/, '')} to {fmtDayMonYear(period.end).replace(/ \d{4}$/, '')}
        </span>
        <b className="font-mono">{money(calc.amount)}</b>
      </div>
      {already && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-2.5 text-[13px]">
          Interest for {monthName(month)} is already added. Adding again will charge it twice.
        </div>
      )}
      <label className="block">
        <span className="block text-[11px] font-bold text-slate-600 mb-1">Interest charged by bank</span>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className={`${inputCls} font-mono font-bold text-xl`} placeholder="₹ 0" />
      </label>
      <label className="block">
        <span className="block text-[11px] font-bold text-slate-600 mb-1">Date</span>
        <input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} className={inputCls} />
      </label>
      {amt > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2.5 flex justify-between text-sm">
          <b>Used</b>
          <span className="font-mono">
            {moneyShort(used)} → <b>{moneyShort(used + amt)}</b>
          </span>
        </div>
      )}
      <ErrorBox message={err} />
      <button type="button" onClick={review} className="w-full h-12 rounded-xl bg-rose-600 text-white font-bold text-sm cursor-pointer">
        {amt > 0 ? `Review ${moneyShort(amt)} interest` : 'Review interest'}
      </button>
      {reviewing && (
        <CenterDialog title="Confirm interest" onClose={() => setReviewing(false)}>
          <div className="font-mono text-3xl font-bold text-rose-600">{money(amt)}</div>
          <div className="text-sm">
            {(
              [
                ['Account', account.name],
                ['Month', fmtMonthLongYear(month)],
                ['Date', fmtDayMonYear(date || today)],
                ['Calculated by app', money(calc.amount)],
                ['Difference', Math.abs(diff) <= 1 ? 'None' : `${diff > 0 ? '+' : '-'}${money(Math.abs(diff))}`],
                ['Used now', moneyShort(used)],
                ['Used after', moneyShort(used + amt)],
              ] as [string, string][]
            ).map(([l, v]) => (
              <div key={l} className="flex justify-between gap-3 py-2.5 border-t border-slate-100">
                <span className="text-slate-500">{l}</span>
                <b className="text-right">{v}</b>
              </div>
            ))}
          </div>
          {Math.abs(diff) > 1 && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-2.5 text-[13px] flex gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>The bank&apos;s amount does not match the app&apos;s calculation. The entry is saved with the bank&apos;s amount and marked with a warning.</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setReviewing(false)} className="h-12 rounded-xl bg-white border border-slate-300 text-sm font-semibold cursor-pointer">
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={confirm} className="h-12 rounded-xl bg-rose-600 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              Confirm &amp; add
            </button>
          </div>
        </CenterDialog>
      )}
    </div>
  );
};

export default CashBankView;
