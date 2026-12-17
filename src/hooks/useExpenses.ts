// Custom expense types (the built-in ones — Office expense, Light bill, Rent, Gas bill, Other expenses — are in code).
// Collection: expense_categories. Who may use it is the same as Cash & Bank (canManageCashBank).

import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../firebase/config';
import type { CashActor } from './useCashBank';
import { normalizeExpenseName } from '../utils/expenseUtils';
import type { ExpenseCategory } from '../types/inventory';

export function useExpenseCategories(enabled: boolean): { categories: ExpenseCategory[]; loaded: boolean } {
  const [state, setState] = useState<{ categories: ExpenseCategory[]; loaded: boolean }>({ categories: [], loaded: false });
  useEffect(() => {
    if (!enabled) {
      setState({ categories: [], loaded: true });
      return;
    }
    const unsub = onSnapshot(
      collection(db, 'expense_categories'),
      (snap) => {
        const categories: ExpenseCategory[] = [];
        snap.forEach((d) => categories.push({ ...(d.data() as Omit<ExpenseCategory, 'id'>), id: d.id }));
        categories.sort((a, b) => a.name.localeCompare(b.name));
        setState({ categories, loaded: true });
      },
      (err) => {
        console.warn('Expense types listener error:', err?.message || err);
        setState((s) => ({ ...s, loaded: true }));
      }
    );
    return () => unsub();
  }, [enabled]);
  return state;
}

export async function addExpenseCategory(actor: CashActor, name: string): Promise<ExpenseCategory> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('No internet connection — nothing was saved. Please try again.');
  }
  const clean = normalizeExpenseName(name);
  const ref = doc(collection(db, 'expense_categories'));
  const batch = writeBatch(db);
  batch.set(ref, { name: clean, createdByUid: actor.uid, createdByName: actor.name, createdAt: serverTimestamp() });
  await batch.commit();
  return { id: ref.id, name: clean };
}
