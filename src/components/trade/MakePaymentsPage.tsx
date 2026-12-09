import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { useTrade } from '../../context/TradeContext';
import { useAuth } from '../../context/AuthContext';
import { mirrorPaymentsToCashBank, useCashBank } from '../../hooks/useCashBank';
import { Purchase } from '../../types/inventory';
import { newId, formatINR, moneyPosition, round2, todayISODate } from '../../utils/tradeMath';
import { ErrorBox } from './TradeUI';

export interface PayableSupplier {
  key: string;
  name: string;
  phone: string;
  address: string;
  gstin: string;
  purchaseIds: string[];
  openingDue: number;
  savedId?: string;
  balanceToPay: number;
}

const MODES: { id: 'cash' | 'upi' | 'bank' | 'cheque'; label: string; ref?: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI', ref: 'UPI ref no. (optional)' },
  { id: 'bank', label: 'Bank', ref: 'UTR no. (optional)' },
  { id: 'cheque', label: 'Cheque', ref: 'Cheque no. and date' },
];

interface Card {
  key: string;
  amount: string;
  mode: 'cash' | 'upi' | 'bank' | 'cheque';
  ref: string;
}

const money = (n: number) => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};
const billTime = (p: Purchase) => {
  const d = (p.receipts || []).find((r) => r.billDate)?.billDate || p.createdAt;
  const t = new Date(d && d.length === 10 ? `${d}T12:00:00` : d).getTime();
  return isNaN(t) ? 0 : t;
};
const cleanAmount = (raw: string) => {
  const c = raw.replace(/[^0-9.]/g, '');
  const i = c.indexOf('.');
  return i === -1 ? c : `${c.slice(0, i)}.${c.slice(i + 1).replace(/\./g, '').slice(0, 2)}`;
};

export const MakePaymentsPage: React.FC<{
  suppliers: PayableSupplier[];
  purchases: Purchase[];
  initialKey?: string | null;
  onBack: () => void;
  onSaved: (count: number, total: number) => void;
}> = ({ suppliers, purchases, initialKey, onBack, onSaved }) => {
  const { recordPurchasePayment, saveSupplier } = useTrade();
  const { permissions, realUserUid, realUserName } = useAuth();
  const cashBank = useCashBank(Boolean(permissions.canManageCashBank));
  const cashAccounts = cashBank.accounts.filter((a) => a.type === 'cash');
  const bankAccounts = cashBank.accounts.filter((a) => a.type !== 'cash');
  const [cashAccountId, setCashAccountId] = useState<string>('');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  useEffect(() => {
    setCashAccountId((v) => v || cashAccounts[0]?.id || '');
    setBankAccountId((v) => v || bankAccounts[0]?.id || '');
  }, [cashBank.accounts.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const owing = suppliers.filter((s) => s.balanceToPay > 0.009);
  const [cards, setCards] = useState<Card[]>(() => {
    const s = initialKey ? owing.find((x) => x.key === initialKey) : undefined;
    return s ? [{ key: s.key, amount: String(s.balanceToPay), mode: 'cash', ref: '' }] : [];
  });
  const [date, setDate] = useState(todayISODate());
  const [picking, setPicking] = useState(cards.length === 0);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const byKey = (k: string) => suppliers.find((s) => s.key === k)!;
  const update = (key: string, patch: Partial<Card>) => {
    setError(null);
    setCards((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  };
  const pickable = useMemo(
    () =>
      owing
        .filter((s) => !cards.some((c) => c.key === s.key))
        .filter((s) => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase())),
    [owing, cards, q]
  );
  const total = round2(cards.reduce((a, c) => a + (Number(c.amount) || 0), 0));
  const valid = cards.filter((c) => Number(c.amount) > 0);

  const save = async () => {
    if (busy || busyRef.current) return;
    setError(null);
    if (valid.length === 0) return setError('Enter an amount.');
    for (const c of valid) {
      const s = byKey(c.key);
      if (Number(c.amount) > s.balanceToPay + 0.009) return setError(`${s.name}: only ${money(s.balanceToPay)} is due.`);
      if (c.mode === 'cheque' && !c.ref.trim()) return setError(`${s.name}: enter the cheque no.`);
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return setError('No internet connection — nothing was saved.');
    busyRef.current = true;
    setBusy(true);
    let done = 0;
    let doneTotal = 0;
    try {
      for (const c of valid) {
        const s = byKey(c.key);
        const amt = round2(Number(c.amount));
        const note = c.ref.trim() ? `${c.mode === 'cheque' ? 'Cheque' : c.mode === 'upi' ? 'UPI ref' : 'UTR'} ${c.ref.trim()}` : undefined;
        let left = amt;
        const linkId = newId();
        // The opening balance is the oldest amount, so it is cleared first
        const openingPay = round2(Math.min(left, Math.max(0, -s.openingDue)));
        if (openingPay > 0.009) {
          await saveSupplier({
            docId: s.savedId,
            details: { name: s.name, phone: s.phone, address: s.address, gstin: s.gstin },
            openingDue: round2(s.openingDue + openingPay),
          });
          left = round2(left - openingPay);
        }
        const unpaid = purchases
          .filter((p) => s.purchaseIds.includes(p.id) && p.status !== 'cancelled' && moneyPosition(p).balance > 0.009)
          .sort((a, b) => billTime(a) - billTime(b));
        for (const po of unpaid) {
          if (left <= 0.009) break;
          const pay = round2(Math.min(left, moneyPosition(po).balance));
          await recordPurchasePayment(po.id, { amount: pay, date, mode: c.mode, note, groupId: linkId });
          left = round2(left - pay);
        }
        // Also show the money in Cash & Bank (cash -> cash account, other modes -> bank account)
        const accountId = c.mode === 'cash' ? cashAccountId : bankAccountId;
        if (accountId) {
          const msg = await mirrorPaymentsToCashBank({ uid: realUserUid, name: realUserName || 'User' }, [
            { accountId, date, kind: 'out', amount: amt, title: s.name, note: note || '', linkType: 'supplier_payment', linkId },
          ]);
          if (msg) setError(`Saved, but not added to Cash & Bank: ${msg}`);
        }
        done += 1;
        doneTotal += amt;
        // This supplier is saved: take the card off so a retry does not pay it twice
        setCards((cs) => cs.filter((x) => x.key !== c.key));
      }
      onSaved(done, round2(doneTotal));
      onBack();
    } catch (e: any) {
      setError(`${done > 0 ? `${done} saved. ` : ''}${e?.message || 'Could not save payment.'}`);
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col">
      <div className="bg-white px-2 py-2 flex items-center gap-1 shrink-0">
        <button type="button" onClick={onBack} className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-lg text-slate-700 shrink-0" aria-label="Back">
          ←
        </button>
        <div className="flex-1 min-w-0 pl-1 text-[17px] font-extrabold text-slate-900 truncate">Make payments</div>
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          aria-label="Payment date"
          className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-sm font-semibold text-slate-700 bg-white"
        />
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-xl mx-auto p-3 space-y-2.5 pb-6">
          {cards.map((c) => {
            const s = byKey(c.key);
            const mode = MODES.find((m) => m.id === c.mode)!;
            return (
              <div key={c.key} className="bg-white rounded-2xl border border-slate-200 p-3.5 space-y-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-extrabold text-slate-900 break-words">{s.name}</div>
                    <div className="text-xs font-semibold text-rose-700">you owe {money(s.balanceToPay)}</div>
                  </div>
                  <button type="button" onClick={() => setCards((cs) => cs.filter((x) => x.key !== c.key))} className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500 shrink-0" aria-label="Remove">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-3">
                    <span className="text-sm font-bold text-slate-400">₹</span>
                    <input
                      aria-label={`Amount paid to ${s.name}`}
                      className="w-full min-w-0 py-2.5 text-base font-extrabold text-slate-900 bg-transparent focus:outline-none"
                      inputMode="decimal"
                      value={c.amount}
                      onChange={(e) => update(c.key, { amount: cleanAmount(e.target.value) })}
                      placeholder="0"
                    />
                  </div>
                  <button type="button" onClick={() => update(c.key, { amount: String(s.balanceToPay) })} className="px-3 py-2.5 rounded-xl text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Full
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => update(c.key, { mode: m.id })}
                      className={`py-2 rounded-lg text-xs font-bold border transition ${c.mode === m.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {mode.ref && (
                  <input
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    value={c.ref}
                    onChange={(e) => update(c.key, { ref: e.target.value })}
                    placeholder={mode.ref}
                  />
                )}
              </div>
            );
          })}

          {picking ? (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-slate-100">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search supplier…" className="flex-1 min-w-0 text-sm bg-transparent focus:outline-none" />
                {cards.length > 0 && (
                  <button type="button" onClick={() => { setPicking(false); setQ(''); }} className="text-slate-500" aria-label="Close">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {pickable.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400">No supplier to pay.</div>
                ) : (
                  pickable.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => {
                        setCards((cs) => [...cs, { key: s.key, amount: String(s.balanceToPay), mode: 'cash', ref: '' }]);
                        setPicking(false);
                        setQ('');
                      }}
                      className="w-full text-left grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-center px-3.5 py-3 hover:bg-slate-50"
                    >
                      <span className="text-[15px] font-semibold text-slate-900 break-words">{s.name}</span>
                      <span className="text-sm font-bold font-mono text-rose-700 whitespace-nowrap">{money(s.balanceToPay)}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            pickable.length > 0 && (
              <button type="button" onClick={() => setPicking(true)} className="w-full py-3 rounded-2xl border-2 border-dashed border-slate-300 text-sm font-bold text-slate-600 flex items-center justify-center gap-1.5">
                <Plus className="w-4 h-4" /> Add supplier
              </button>
            )
          )}
          {permissions.canManageCashBank && cashBank.accounts.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2">
              <div className="text-[11px] font-bold tracking-wider text-slate-500 uppercase">Take from Cash &amp; Bank</div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-600 mb-1">Cash payments</span>
                  <select value={cashAccountId} onChange={(e) => setCashAccountId(e.target.value)} className="w-full px-2 py-2 bg-white border border-slate-200 rounded-xl text-xs">
                    {cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    <option value="">Do not add</option>
                  </select>
                </label>
                <label className="block">
                  <span className="block text-[11px] font-semibold text-slate-600 mb-1">UPI / bank / cheque</span>
                  <select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} className="w-full px-2 py-2 bg-white border border-slate-200 rounded-xl text-xs">
                    {bankAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    <option value="">Do not add</option>
                  </select>
                </label>
              </div>
            </div>
          )}
          <ErrorBox message={error} />
        </div>
      </div>

      <div className="bg-white border-t border-slate-200 px-3 pt-2.5 pb-3 shrink-0">
        <div className="max-w-xl mx-auto">
          <button
            type="button"
            onClick={save}
            disabled={busy || valid.length === 0}
            className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-base font-extrabold"
          >
            {busy ? 'Saving…' : valid.length > 0 ? `Save ${valid.length} ${valid.length === 1 ? 'payment' : 'payments'} · ${money(total)}` : 'Save payments'}
          </button>
        </div>
      </div>
    </div>
  );
};
