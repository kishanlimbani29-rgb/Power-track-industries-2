// Pure money logic for Cash & Bank: balances, statements, limits and OD interest.
// No Firebase or React in here, so every rule can be unit-tested.

import type { CashAccount, CashEntry } from '../types/inventory';

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const signed = (e: Pick<CashEntry, 'kind' | 'amount'>): number => (e.kind === 'in' ? e.amount : -e.amount);

/** Current balance of one account (OD accounts are negative while money is used). */
export function accountBalance(account: CashAccount, entries: CashEntry[]): number {
  let b = account.openingBalance;
  for (const e of entries) if (e.accountId === account.id) b += signed(e);
  return round2(b);
}

/** Balance at the end of a day (entries dated on or before `dateISO`). */
export function balanceOnDate(
  account: CashAccount,
  entries: CashEntry[],
  dateISO: string,
  skip?: (e: CashEntry) => boolean
): number {
  let b = account.openingBalance;
  for (const e of entries) {
    if (e.accountId !== account.id || e.date > dateISO) continue;
    if (skip && skip(e)) continue;
    b += signed(e);
  }
  return round2(b);
}

/** Why an account balance would be invalid, or '' when it is fine. */
export function balanceProblem(account: CashAccount, balance: number): string {
  if (account.type === 'od') {
    const limit = account.creditLimit ?? 0;
    return -balance > limit + 0.005 ? `${account.name} would go over its limit` : '';
  }
  return balance < -0.005 ? `${account.name} would go below zero` : '';
}

/** Check a set of accounts against a proposed list of entries. Returns '' when all are fine. */
export function checkAccounts(accounts: CashAccount[], proposed: CashEntry[], ids: string[]): string {
  for (const id of new Set(ids)) {
    const a = accounts.find((x) => x.id === id);
    if (!a) return 'Account not found';
    const msg = balanceProblem(a, accountBalance(a, proposed));
    if (msg) return msg;
  }
  return '';
}

export interface StatementRow {
  entry: CashEntry;
  balance: number;
}

export interface Statement {
  openingBalance: number; // balance at the start of the month
  rows: StatementRow[];
  totalIn: number;
  totalOut: number;
  closingBalance: number;
}

/** One month of an account, oldest first, with the running balance after each entry. */
export function buildStatement(account: CashAccount, entries: CashEntry[], monthKey: string): Statement {
  const mine = entries
    .filter((e) => e.accountId === account.id)
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  let run = account.openingBalance;
  for (const e of mine) if (e.date.slice(0, 7) < monthKey) run += signed(e);
  const openingBalance = round2(run);
  const rows: StatementRow[] = [];
  let totalIn = 0;
  let totalOut = 0;
  for (const e of mine) {
    if (e.date.slice(0, 7) !== monthKey) continue;
    run += signed(e);
    if (e.kind === 'in') totalIn += e.amount;
    else totalOut += e.amount;
    rows.push({ entry: e, balance: round2(run) });
  }
  return { openingBalance, rows, totalIn: round2(totalIn), totalOut: round2(totalOut), closingBalance: round2(run) };
}

/** All months that have entries, plus the current one, newest first. */
export function statementMonths(account: CashAccount, entries: CashEntry[], currentMonth: string): string[] {
  const set = new Set<string>([currentMonth]);
  for (const e of entries) if (e.accountId === account.id) set.add(e.date.slice(0, 7));
  return [...set].sort().reverse();
}

// ---------------------------------------------------------------------------
// OD interest
// ---------------------------------------------------------------------------

const pad2 = (n: number) => String(n).padStart(2, '0');

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** The dates one interest charge covers: day after the interest day, up to and including the next interest day. */
export function interestPeriod(account: CashAccount, monthKey: string): { start: string; end: string } {
  const [y, m] = monthKey.split('-').map(Number);
  const day = Math.min(Math.max(Math.round(account.interestDay || 1), 1), 28);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return { start: `${y}-${pad2(m)}-${pad2(day + 1)}`, end: `${ny}-${pad2(nm)}-${pad2(day)}` };
}

/**
 * Interest the bank should charge for the period that starts in `monthKey`.
 * Each day: closing balance x rate / 365, only while the account is overdrawn.
 * The interest posted on the last day itself is left out of that day's balance.
 * Rounded to whole rupees, like the bank.
 */
export function calculateOdInterest(
  account: CashAccount,
  entries: CashEntry[],
  monthKey: string,
  todayISO: string
): { amount: number; days: number } {
  const rate = account.interestRate || 0;
  const { start, end } = interestPeriod(account, monthKey);
  const mine = entries.filter((e) => e.accountId === account.id);
  let total = 0;
  let days = 0;
  for (let d = start; d <= end && d <= todayISO; d = addDays(d, 1)) {
    const close = balanceOnDate(account, mine, d, (e) => e.source === 'interest' && e.date === end);
    days += 1;
    if (close < 0) total += (-close * rate) / 100 / 365;
  }
  return { amount: Math.round(total), days };
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const monthName = (monthKey: string): string => MONTH_NAMES[Number(monthKey.slice(5, 7)) - 1] || monthKey;

/** Interest entries differ from the app's calculation by more than this many rupees -> show a warning. */
export const INTEREST_TOLERANCE = 1;

/** For an interest entry: what the app calculated and how far the bank's amount is from it. null = matches. */
export function interestMismatch(
  account: CashAccount,
  entries: CashEntry[],
  entry: CashEntry,
  todayISO: string
): { calculated: number; difference: number } | null {
  if (account.type !== 'od' || entry.source !== 'interest' || entry.kind !== 'out' || !entry.interestMonth) return null;
  const calculated = calculateOdInterest(account, entries, entry.interestMonth, todayISO).amount;
  const difference = round2(entry.amount - calculated);
  return Math.abs(difference) <= INTEREST_TOLERANCE ? null : { calculated, difference };
}
