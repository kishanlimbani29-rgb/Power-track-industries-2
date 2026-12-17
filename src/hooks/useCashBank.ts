// Live Firestore data and mutations for Cash & Bank.
// Collections: cash_accounts (one per cash box / bank / OD account) and cash_entries (every money in / out).
// Money rules (no negative balance, OD limit) are checked in the screen with cashBankUtils BEFORE any save;
// Firestore rules still guard who may write and what the data looks like.

import { useEffect, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { db } from '../firebase/config';
import type { CashAccount, CashAccountType, CashEntry, CashEntrySource } from '../types/inventory';

export interface CashActor {
  uid: string;
  name: string;
}

const assertOnline = () => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('No internet connection — nothing was saved. Please try again.');
  }
};

export const friendlyCashError = (err: any, fallback = 'Could not save. Please try again.'): string => {
  const msg = String(err?.message || err || '');
  if (/offline|network|unavailable/i.test(msg)) return 'No internet connection — nothing was saved. Please try again.';
  if (/permission|insufficient/i.test(msg)) {
    return "You don't have access to save this yet. Make sure the latest Firestore rules are deployed.";
  }
  return msg || fallback;
};

export interface CashBankState {
  accounts: CashAccount[];
  entries: CashEntry[];
  loaded: boolean;
  error: string | null;
}

export function useCashBank(enabled: boolean): CashBankState {
  const [state, setState] = useState<CashBankState>({ accounts: [], entries: [], loaded: false, error: null });

  useEffect(() => {
    if (!enabled) {
      setState({ accounts: [], entries: [], loaded: true, error: null });
      return;
    }
    let accountsDone = false;
    let entriesDone = false;
    const fail = (label: string) => (err: any) => {
      console.warn(`Cash & Bank (${label}) listener error:`, err?.message || err);
      const blocked = /permission|insufficient/i.test(err?.message || '');
      setState((s) => ({
        ...s,
        loaded: true,
        error: blocked
          ? "Cash & Bank can't load yet: the database rules for it aren't live yet."
          : friendlyCashError(err, `Could not load ${label}.`),
      }));
    };
    const markLoaded = () => {
      if (accountsDone && entriesDone) setState((s) => ({ ...s, loaded: true }));
    };
    const u1 = onSnapshot(
      collection(db, 'cash_accounts'),
      (snap) => {
        const accounts: CashAccount[] = [];
        snap.forEach((d) => accounts.push({ ...(d.data() as Omit<CashAccount, 'id'>), id: d.id }));
        // cash first, then bank, then OD; oldest first inside a group
        const rank: Record<string, number> = { cash: 0, bank: 1, od: 2 };
        accounts.sort((a, b) => rank[a.type] - rank[b.type] || a.name.localeCompare(b.name));
        accountsDone = true;
        setState((s) => ({ ...s, accounts, error: null }));
        markLoaded();
      },
      fail('accounts')
    );
    const u2 = onSnapshot(
      collection(db, 'cash_entries'),
      (snap) => {
        const entries: CashEntry[] = [];
        snap.forEach((d) => entries.push({ ...(d.data() as Omit<CashEntry, 'id'>), id: d.id }));
        entries.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
        entriesDone = true;
        setState((s) => ({ ...s, entries, error: null }));
        markLoaded();
      },
      fail('entries')
    );
    return () => {
      u1();
      u2();
    };
  }, [enabled]);

  return state;
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export interface AccountInput {
  name: string;
  type: CashAccountType;
  subtitle: string;
  openingBalance: number;
  creditLimit?: number;
  interestRate?: number;
  interestDay?: number;
}

export async function addCashAccount(actor: CashActor, input: AccountInput): Promise<string> {
  assertOnline();
  const ref = doc(collection(db, 'cash_accounts'));
  const data: Record<string, unknown> = {
    name: input.name.trim(),
    type: input.type,
    subtitle: input.subtitle.trim(),
    openingBalance: input.openingBalance,
    createdByUid: actor.uid,
    createdByName: actor.name,
    createdAt: serverTimestamp(),
  };
  if (input.type === 'od') {
    if (input.creditLimit !== undefined) data.creditLimit = input.creditLimit;
    if (input.interestRate !== undefined) data.interestRate = input.interestRate;
    if (input.interestDay !== undefined) data.interestDay = input.interestDay;
  }
  const batch = writeBatch(db);
  batch.set(ref, data);
  await batch.commit();
  return ref.id;
}

export async function updateCashAccount(id: string, type: CashAccountType, input: Omit<AccountInput, 'type'>): Promise<void> {
  assertOnline();
  const data: Record<string, unknown> = {
    name: input.name.trim(),
    subtitle: input.subtitle.trim(),
    openingBalance: input.openingBalance,
  };
  if (type === 'od') {
    if (input.creditLimit !== undefined) data.creditLimit = input.creditLimit;
    if (input.interestRate !== undefined) data.interestRate = input.interestRate;
    if (input.interestDay !== undefined) data.interestDay = input.interestDay;
  }
  const batch = writeBatch(db);
  batch.update(doc(db, 'cash_accounts', id), data);
  await batch.commit();
}

export async function deleteCashAccount(id: string): Promise<void> {
  assertOnline();
  await deleteDoc(doc(db, 'cash_accounts', id));
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

export interface NewEntry {
  accountId: string;
  date: string;
  kind: 'in' | 'out';
  amount: number;
  title: string;
  note?: string;
  source?: CashEntrySource;
  interestMonth?: string;
  linkType?: 'driver_payment' | 'customer_payment' | 'supplier_payment' | 'staff_payment';
  linkId?: string;
  /** Paid to / received from an expense type: its id */
  expenseId?: string;
}

const entryData = (actor: CashActor, e: NewEntry, transferId?: string): Record<string, unknown> => {
  const data: Record<string, unknown> = {
    accountId: e.accountId,
    date: e.date,
    kind: e.kind,
    amount: e.amount,
    title: e.title.trim(),
    note: (e.note || '').trim(),
    source: e.source || 'manual',
    createdByUid: actor.uid,
    createdByName: actor.name,
    createdAt: serverTimestamp(),
  };
  if (transferId) data.transferId = transferId;
  if (e.interestMonth) data.interestMonth = e.interestMonth;
  if (e.linkType && e.linkId) {
    data.linkType = e.linkType;
    data.linkId = e.linkId;
  }
  if (e.expenseId) data.expenseId = e.expenseId;
  return data;
};

/** Save several one-sided entries together (all or nothing). */
export async function addCashEntries(actor: CashActor, entries: NewEntry[]): Promise<void> {
  assertOnline();
  const batch = writeBatch(db);
  for (const e of entries) batch.set(doc(collection(db, 'cash_entries')), entryData(actor, e));
  await batch.commit();
}

export interface TransferInput {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  amount: number;
  date: string;
  note?: string;
}

/** Money moved between two of your own accounts: one entry out, one entry in, linked by transferId. */
export async function addCashTransfers(actor: CashActor, transfers: TransferInput[]): Promise<void> {
  assertOnline();
  const batch = writeBatch(db);
  for (const t of transfers) {
    const transferId = doc(collection(db, 'cash_entries')).id;
    batch.set(
      doc(collection(db, 'cash_entries')),
      entryData(actor, { accountId: t.fromId, date: t.date, kind: 'out', amount: t.amount, title: t.toName, note: t.note, source: 'transfer' }, transferId)
    );
    batch.set(
      doc(collection(db, 'cash_entries')),
      entryData(actor, { accountId: t.toId, date: t.date, kind: 'in', amount: t.amount, title: t.fromName, note: t.note, source: 'transfer' }, transferId)
    );
  }
  await batch.commit();
}

export interface EntryPatch {
  amount: number;
  date: string;
  note: string;
  accountId: string;
}

/** Edit an entry. For a transfer the other side is changed too (amount, date, note); accounts stay as they are. */
export async function updateCashEntry(entry: CashEntry, patch: EntryPatch, partner?: CashEntry): Promise<void> {
  assertOnline();
  const batch = writeBatch(db);
  const note = patch.note.trim();
  if (entry.transferId) {
    const shared = { amount: patch.amount, date: patch.date, note };
    batch.update(doc(db, 'cash_entries', entry.id), { ...shared, accountId: entry.accountId });
    if (partner) batch.update(doc(db, 'cash_entries', partner.id), { ...shared, accountId: partner.accountId });
  } else {
    batch.update(doc(db, 'cash_entries', entry.id), { amount: patch.amount, date: patch.date, note, accountId: patch.accountId });
  }
  await batch.commit();
}

/** Delete an entry (and the other side of its transfer). */
export async function deleteCashEntry(entry: CashEntry, partner?: CashEntry): Promise<void> {
  assertOnline();
  if (!partner) {
    await deleteDoc(doc(db, 'cash_entries', entry.id));
    return;
  }
  const batch = writeBatch(db);
  batch.delete(doc(db, 'cash_entries', entry.id));
  batch.delete(doc(db, 'cash_entries', partner.id));
  await batch.commit();
}

export interface MirrorLine {
  accountId: string;
  date: string;
  kind: 'in' | 'out';
  amount: number;
  title: string;
  note?: string;
  linkType: 'driver_payment' | 'customer_payment' | 'supplier_payment' | 'staff_payment';
  linkId: string;
}

const inFlightMirrorKeys = new Set<string>();

/**
 * Mirror payments made in another screen (driver, customer ...) into Cash & Bank.
 * Never throws: the real payment is already saved, so a failure here only returns a message to show.
 * Deduplicates by (linkType, linkId) both in-batch and against existing cash_entries so duplicates cannot happen.
 */
export async function mirrorPaymentsToCashBank(actor: CashActor, lines: MirrorLine[]): Promise<string | null> {
  if (lines.length === 0) return null;
  const deduped: MirrorLine[] = [];
  const batchKeys = new Set<string>();
  const lockedKeys: string[] = [];
  for (const l of lines) {
    if (!l.linkType || !l.linkId) {
      deduped.push(l);
      continue;
    }
    const key = `${l.linkType}:${l.linkId}`;
    if (batchKeys.has(key) || inFlightMirrorKeys.has(key)) continue;
    batchKeys.add(key);
    inFlightMirrorKeys.add(key);
    lockedKeys.push(key);
    deduped.push(l);
  }
  if (deduped.length === 0) return null;
  try {
    const toWrite: MirrorLine[] = [];
    for (const l of deduped) {
      if (l.linkType && l.linkId) {
        const existing = await findLinkedCashEntries(l.linkType, l.linkId);
        if (existing.length > 0) continue;
      }
      toWrite.push(l);
    }
    if (toWrite.length === 0) return null;
    await addCashEntries(
      actor,
      toWrite.map((l) => ({ ...l, source: 'payment' as const }))
    );
    return null;
  } catch (err: any) {
    return friendlyCashError(err);
  } finally {
    for (const k of lockedKeys) inFlightMirrorKeys.delete(k);
  }
}

export const mirrorPaymentToCashBank = (
  actor: CashActor,
  input: { accountId: string; date: string; amount: number; title: string; note?: string; linkType: 'driver_payment'; linkId: string }
) => mirrorPaymentsToCashBank(actor, [{ ...input, kind: 'out' }]);


// ---------------------------------------------------------------------------
// Keeping a payment and its Cash & Bank entry in step
// ---------------------------------------------------------------------------

const round2c = (n: number) => Math.round(n * 100) / 100;

/** The Cash & Bank entries made from one payment (same linkType + linkId). */
export async function findLinkedCashEntries(linkType: MirrorLine['linkType'], linkId: string): Promise<CashEntry[]> {
  const snap = await getDocs(query(collection(db, 'cash_entries'), where('linkType', '==', linkType), where('linkId', '==', linkId)));
  return snap.docs.map((d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }) as unknown as CashEntry);
}

/**
 * A payment was changed in its own screen: change its Cash & Bank entry the same way.
 * - date: moves the entry to that date
 * - amountDelta: added to the entry amount (negative when the payment shrinks or is removed); at 0 the entry is deleted
 * Never throws: the payment itself is already changed, so a failure only returns a message to show.
 */
export async function syncCashEntryFromPayment(
  linkType: MirrorLine['linkType'],
  linkId: string,
  change: { date?: string; amountDelta?: number; accountId?: string; entryId?: string }
): Promise<string | null> {
  try {
    assertOnline();
    let entries = linkId ? await findLinkedCashEntries(linkType, linkId) : [];
    if (entries.length === 0 && change.entryId) {
      const snap = await getDoc(doc(db, 'cash_entries', change.entryId));
      if (snap.exists()) {
        entries = [{ ...(snap.data() as Record<string, unknown>), id: snap.id } as unknown as CashEntry];
      }
    }
    for (const e of entries) {
      const nextAmount = round2c((e.amount || 0) + (change.amountDelta || 0));
      if (nextAmount <= 0.009) {
        await deleteCashEntry(e);
      } else {
        await updateCashEntry(e, {
          amount: nextAmount,
          date: change.date || e.date,
          note: e.note || '',
          accountId: change.accountId || e.accountId,
        });
      }
    }
    return null;
  } catch (err: any) {
    return friendlyCashError(err);
  }
}
