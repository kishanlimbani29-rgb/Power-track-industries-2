// Expenses = money paid to (or received back from) an expense type such as Rent or Light bill, plus the
// salary paid to staff and the ride payments to drivers, which come from the linked Cash & Bank entries.
// Everything is worked out from Cash & Bank entries, so there is one place the money is recorded.

import type { CashEntry } from '../types/inventory';

export interface ExpenseType {
  id: string;
  name: string;
}

export const DEFAULT_EXPENSE_TYPES: ExpenseType[] = [
  { id: 'default-office', name: 'Office expense' },
  { id: 'default-light', name: 'Light bill' },
  { id: 'default-rent', name: 'Rent' },
  { id: 'default-gas', name: 'Gas bill' },
  { id: 'default-other', name: 'Other expenses' },
];

export interface ExpenseTypeDoc extends ExpenseType {
  removed?: boolean;
}

/**
 * Built-in types first (a saved doc with the built-in id renames or removes it), then the custom ones A to Z.
 * Removed types are left out; their old entries stay visible under the name they were saved with.
 */
export function allExpenseTypes(docs: ExpenseTypeDoc[]): ExpenseType[] {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const builtIn: ExpenseType[] = [];
  for (const t of DEFAULT_EXPENSE_TYPES) {
    const d = byId.get(t.id);
    if (d?.removed) continue;
    builtIn.push({ id: t.id, name: d?.name?.trim() ? d.name : t.name });
  }
  const builtInIds = new Set(DEFAULT_EXPENSE_TYPES.map((t) => t.id));
  const extra = docs
    .filter((d) => !builtInIds.has(d.id) && !d.removed)
    .map((d) => ({ id: d.id, name: d.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...builtIn, ...extra];
}

export const normalizeExpenseName = (name: string): string => name.trim().replace(/\s+/g, ' ');

/** null when the name can be added; otherwise why not. Salary and Rides are reserved (they are automatic). */
export function checkNewExpenseName(name: string, types: ExpenseType[], exceptId?: string): string | null {
  const n = normalizeExpenseName(name);
  if (!n) return 'Enter a name';
  if (n.length > 60) return 'Name is too long';
  const key = n.toLowerCase();
  if (key === 'salary' || key === 'rides') return `"${n}" is already counted automatically`;
  if (types.some((t) => t.id !== exceptId && t.name.trim().toLowerCase() === key)) return `"${n}" already exists`;
  return null;
}

export type ExpenseRowKind = 'salary' | 'rides' | 'type';

export interface ExpenseRow {
  key: string;
  name: string;
  kind: ExpenseRowKind;
  paid: number;
  received: number;
  /** paid minus received */
  net: number;
  count: number;
  /** share of the month's total, 0 to 100 (one decimal) */
  share: number;
  entryIds: string[];
}

export interface ExpenseReport {
  month: string;
  rows: ExpenseRow[];
  total: number;
  /** Salary + Rides (worked out from staff and driver payments) */
  autoTotal: number;
  /** Everything else (typed in as an expense type) */
  typedTotal: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildExpenseReport(entries: CashEntry[], types: ExpenseType[], month: string): ExpenseReport {
  const salary: ExpenseRow = blank('salary', 'Salary', 'salary');
  const rides: ExpenseRow = blank('rides', 'Rides', 'rides');
  const typeRows = new Map<string, ExpenseRow>();
  for (const t of types) typeRows.set(t.id, blank(t.id, t.name, 'type'));

  for (const e of entries) {
    if (!e.date || !e.date.startsWith(month)) continue;
    if (e.linkType === 'staff_payment') {
      if (e.kind === 'out') add(salary, e);
      continue;
    }
    if (e.linkType === 'driver_payment') {
      if (e.kind === 'out') add(rides, e);
      continue;
    }
    if (e.expenseId) {
      let row = typeRows.get(e.expenseId);
      if (!row) {
        // the type was removed or is not loaded: keep the money visible under the name it was saved with
        row = blank(e.expenseId, e.title || 'Other', 'type');
        typeRows.set(e.expenseId, row);
      }
      add(row, e);
    }
  }

  const rows = [salary, rides, ...typeRows.values()];
  for (const r of rows) {
    r.paid = r2(r.paid);
    r.received = r2(r.received);
    r.net = r2(r.paid - r.received);
  }
  const total = r2(rows.reduce((s, r) => s + r.net, 0));
  const autoTotal = r2(salary.net + rides.net);
  for (const r of rows) r.share = total > 0.009 ? Math.round((r.net / total) * 1000) / 10 : 0;
  return { month, rows, total, autoTotal, typedTotal: r2(total - autoTotal) };
}

function blank(key: string, name: string, kind: ExpenseRowKind): ExpenseRow {
  return { key, name, kind, paid: 0, received: 0, net: 0, count: 0, share: 0, entryIds: [] };
}

function add(row: ExpenseRow, e: CashEntry) {
  if (e.kind === 'out') row.paid += e.amount;
  else row.received += e.amount;
  row.count += 1;
  row.entryIds.push(e.id);
}

/** "2026-12" shifted by delta months */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

/** Every Cash & Bank entry that belongs to one expense row (all months), oldest first. */
export function entriesForExpense(entries: CashEntry[], key: string): CashEntry[] {
  const mine = entries.filter((e) => {
    if (e.linkType === 'staff_payment') return key === 'salary' && e.kind === 'out';
    if (e.linkType === 'driver_payment') return key === 'rides' && e.kind === 'out';
    return key !== 'salary' && key !== 'rides' && e.expenseId === key;
  });
  return mine.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
}

export interface ExpenseLedger {
  month: string;
  rows: { entry: CashEntry; balance: number }[];
  paid: number;
  received: number;
  /** paid minus received for the month */
  net: number;
}

/** One month of an expense as a ledger: each entry with the running total for the month. */
export function buildExpenseLedger(entries: CashEntry[], key: string, month: string): ExpenseLedger {
  let run = 0;
  let paid = 0;
  let received = 0;
  const rows = entriesForExpense(entries, key)
    .filter((e) => e.date.startsWith(month))
    .map((entry) => {
      if (entry.kind === 'out') {
        paid += entry.amount;
        run += entry.amount;
      } else {
        received += entry.amount;
        run -= entry.amount;
      }
      return { entry, balance: r2(run) };
    });
  return { month, rows, paid: r2(paid), received: r2(received), net: r2(paid - received) };
}

/** Months that have entries for this expense plus the current one, newest first. */
export function expenseLedgerMonths(entries: CashEntry[], key: string, currentMonth: string): string[] {
  const set = new Set<string>([currentMonth]);
  for (const e of entriesForExpense(entries, key)) set.add(e.date.slice(0, 7));
  return [...set].sort().reverse();
}
