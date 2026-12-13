import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Loader2,
  MessageCircle,
  Plus,
  X,
} from 'lucide-react';
import {
  BatchCustomerPaymentInput,
  BatchCustomerPaymentSaved,
  ReceivePaymentMode,
  useTrade,
} from '../../context/TradeContext';
import { useInventory } from '../../context/InventoryContext';
import { useAuth } from '../../context/AuthContext';
import { mirrorPaymentsToCashBank, MirrorLine, useCashBank } from '../../hooks/useCashBank';
import { istTodayISO } from '../../utils/ridesUtils';
import { formatINR, newId, round2 } from '../../utils/tradeMath';
import { CustomerAccount } from './customerKhata';
import { getInitials } from './CustomerAccountPage';
import { ErrorBox } from './TradeUI';

export interface CustomerReceivePaymentPageProps {
  customerKey: string;
  customerAccounts: CustomerAccount[];
  onBack: () => void;
}

interface PaymentCardDraft {
  id: string;
  accountId: string;
  amount: string;
  date: string;
  touchedAccount: boolean;
}

interface SavedSummary {
  date: string;
  totalAmount: number;
  totalPaymentsCount: number;
  customer: BatchCustomerPaymentSaved;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const ACCOUNT_RANK: Record<string, number> = { cash: 0, bank: 1, od: 2 };

const fmtMoney = (n: number): string => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};

function formatDayMonthYear(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const day = Number(parts[2]);
  const monthIdx = Number(parts[1]) - 1;
  const year = parts[0];
  if (!Number.isFinite(day) || monthIdx < 0 || monthIdx > 11) return isoDate;
  return `${day} ${MONTHS_SHORT[monthIdx]} ${year}`;
}

function sanitizeAmountInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx === -1) return cleaned;
  const intPart = cleaned.slice(0, dotIdx);
  const decPart = cleaned.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2);
  return `${intPart}.${decPart}`;
}

function parseAmount(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return round2(n);
}

function formatPaymentNote(mode: ReceivePaymentMode, rawRef: string): string | undefined {
  const trimmed = rawRef.trim();
  if (!trimmed) return undefined;
  if (mode === 'upi') return /^upi\s*ref\b/i.test(trimmed) ? trimmed : `UPI ref ${trimmed}`;
  if (mode === 'bank') return /^utr\b/i.test(trimmed) ? trimmed : `UTR ${trimmed}`;
  if (mode === 'cheque') return /^cheque\b/i.test(trimmed) ? trimmed : `Cheque ${trimmed}`;
  return undefined;
}

function buildWhatsAppReceiptUrl(customer: BatchCustomerPaymentSaved, isoDate: string): string {
  const dateText = formatDayMonthYear(isoDate);
  const modeLines = customer.lines.map((l) => {
    const label = l.mode === 'cash' ? 'Cash' : 'Bank';
    const refPart = l.note ? ` (${l.note})` : '';
    return `${label}: ${fmtMoney(l.amount)}${refPart}`;
  });

  let balanceLine = 'Balance due: ₹0 (Paid in full)';
  if (customer.balanceDueAfter > 0.009) {
    balanceLine = `Balance due: ${fmtMoney(customer.balanceDueAfter)}`;
  } else if (customer.balanceDueAfter < -0.009) {
    balanceLine = `Advance balance: ${fmtMoney(Math.abs(customer.balanceDueAfter))}`;
  }

  const message = [
    'Power Track Industries',
    'Payment received',
    '',
    `Party: ${customer.partyName}`,
    `Date: ${dateText}`,
    '',
    ...modeLines,
    '',
    `Total paid: ${fmtMoney(customer.totalPaid)}`,
    balanceLine,
  ].join('\n');

  const digits = (customer.partyPhone || '').replace(/\D/g, '');
  const phone10 = digits.length >= 10 ? digits.slice(-10) : '';
  const base = phone10 ? `https://wa.me/91${phone10}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(message)}`;
}

export const CustomerReceivePaymentPage: React.FC<CustomerReceivePaymentPageProps> = ({
  customerKey,
  customerAccounts,
  onBack,
}) => {
  const trade = useTrade();
  const { showActionToast } = useInventory();
  const { permissions, realUserUid, realUserName } = useAuth();
  const cashBank = useCashBank(Boolean(permissions.canManageCashBank));

  useEffect(() => {
    trade.loadAllTrade();
  }, [trade.loadAllTrade]);

  const orderedAccounts = useMemo(
    () =>
      [...cashBank.accounts].sort(
        (a, b) =>
          (ACCOUNT_RANK[a.type] ?? 9) - (ACCOUNT_RANK[b.type] ?? 9) ||
          a.name.localeCompare(b.name)
      ),
    [cashBank.accounts]
  );

  const hasCashBankAccounts = orderedAccounts.length > 0;
  const firstCashAccount = useMemo(
    () => orderedAccounts.find((a) => a.type === 'cash') || orderedAccounts[0] || null,
    [orderedAccounts]
  );
  const firstBankAccount = useMemo(
    () => orderedAccounts.find((a) => a.type !== 'cash') || orderedAccounts[0] || null,
    [orderedAccounts]
  );

  const todayIST = useMemo(() => istTodayISO(), []);

  const [cards, setCards] = useState<PaymentCardDraft[]>(() => [
    {
      id: newId(),
      accountId: 'mode:cash',
      amount: '',
      date: istTodayISO(),
      touchedAccount: false,
    },
  ]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [savedSummary, setSavedSummary] = useState<SavedSummary | null>(null);

  // Sync untouched card defaults once Cash & Bank accounts load
  useEffect(() => {
    if (!hasCashBankAccounts) return;
    setCards((prev) =>
      prev.map((c, idx) => {
        if (c.touchedAccount && orderedAccounts.some((a) => a.id === c.accountId)) {
          return c;
        }
        const defaultId =
          idx === 0
            ? firstCashAccount?.id || orderedAccounts[0].id
            : firstBankAccount?.id || orderedAccounts[0].id;
        return c.accountId === defaultId ? c : { ...c, accountId: defaultId };
      })
    );
  }, [hasCashBankAccounts, orderedAccounts, firstCashAccount, firstBankAccount]);

  const account = useMemo(
    () => customerAccounts.find((c) => c.key === customerKey) || null,
    [customerAccounts, customerKey]
  );

  const totalEntered = useMemo(
    () => round2(cards.reduce((sum, c) => sum + parseAmount(c.amount), 0)),
    [cards]
  );

  const handleUpdateCard = (id: string, patch: Partial<PaymentCardDraft>) => {
    setCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    setError(null);
  };

  const handleAddCard = () => {
    const defaultAccountId = hasCashBankAccounts
      ? firstBankAccount?.id || orderedAccounts[0].id
      : 'mode:bank';
    setCards((prev) => [
      ...prev,
      {
        id: newId(),
        accountId: defaultAccountId,
        amount: '',
        date: istTodayISO(),
        touchedAccount: false,
      },
    ]);
    setError(null);
  };

  const handleRemoveCard = (id: string) => {
    setCards((prev) => (prev.length <= 1 ? prev : prev.filter((c) => c.id !== id)));
    setError(null);
  };

  const handleSave = async () => {
    if (!account || saving || savingRef.current || !trade.tradeFullyLoaded) return;
    setError(null);

    const prepared: {
      card: PaymentCardDraft;
      amount: number;
      mode: ReceivePaymentMode;
      lineId: string;
    }[] = [];

    for (const card of cards) {
      const amt = parseAmount(card.amount);
      if (amt <= 0.009) {
        setError('Enter an amount for every payment.');
        return;
      }

      if (!card.date || !/^\d{4}-\d{2}-\d{2}$/.test(card.date)) {
        setError('Choose a valid date for every payment.');
        return;
      }

      if (card.date > todayIST) {
        setError('Payment date cannot be in the future.');
        return;
      }

      let mode: ReceivePaymentMode;
      if (hasCashBankAccounts) {
        const chosen = orderedAccounts.find((a) => a.id === card.accountId);
        if (!chosen) {
          setError('Choose an account for every payment.');
          return;
        }
        mode = chosen.type === 'cash' ? 'cash' : 'bank';
      } else {
        if (card.accountId !== 'mode:cash' && card.accountId !== 'mode:bank') {
          setError('Choose an account for every payment.');
          return;
        }
        mode = card.accountId === 'mode:cash' ? 'cash' : 'bank';
      }

      prepared.push({
        card,
        amount: amt,
        mode,
        lineId: newId(),
      });
    }

    // Group by date, oldest date first
    const byDate = new Map<string, typeof prepared>();
    for (const item of prepared) {
      const list = byDate.get(item.card.date) || [];
      list.push(item);
      byDate.set(item.card.date, list);
    }
    const sortedDates = Array.from(byDate.keys()).sort();

    savingRef.current = true;
    setSaving(true);
    const mirrorLines: MirrorLine[] = [];
    let alreadyMirrored = false;
    try {
      let runningDue = round2(account.balanceDue);
      let latestDueAfter = runningDue;
      let totalPaidAll = 0;
      let totalCount = 0;
      const allSavedLines: BatchCustomerPaymentSaved['lines'] = [];

      for (const dateKey of sortedDates) {
        const itemsForDate = byDate.get(dateKey)!;
        const groupInput: BatchCustomerPaymentInput = {
          savedCustomerId: account.savedCustomerId,
          partyKey: account.key,
          partyName: account.name,
          partyPhone: account.phone || undefined,
          unpaidSaleIds: account.unpaidBills.map((b) => b.id),
          balanceDueBefore: runningDue,
          lines: itemsForDate.map((item) => ({
            id: item.lineId,
            mode: item.mode,
            amount: item.amount,
            note: formatPaymentNote(item.mode, ''),
          })),
        };

        const res = await trade.recordBatchCustomerPayments({
          date: dateKey,
          groups: [groupInput],
        });

        const dateSum = round2(itemsForDate.reduce((s, item) => s + item.amount, 0));
        runningDue = round2(runningDue - dateSum);
        totalPaidAll = round2(totalPaidAll + res.totalAmount);
        totalCount += res.totalPaymentsCount;

        const savedGroup = res.customers[0];
        if (savedGroup) {
          latestDueAfter = savedGroup.balanceDueAfter;
          allSavedLines.push(...savedGroup.lines);
        } else {
          latestDueAfter = Math.abs(runningDue) <= 0.009 ? 0 : runningDue;
        }

        if (hasCashBankAccounts) {
          for (const item of itemsForDate) {
            mirrorLines.push({
              accountId: item.card.accountId,
              date: item.card.date,
              kind: 'in',
              amount: item.amount,
              title: account.name,
              note: '',
              linkType: 'customer_payment',
              linkId: item.lineId,
            });
          }
        }
      }

      if (mirrorLines.length > 0) {
        alreadyMirrored = true;
        const msg = await mirrorPaymentsToCashBank(
          { uid: realUserUid, name: realUserName || 'User' },
          mirrorLines
        );
        if (msg) {
          showActionToast('Saved, but not added to Cash & Bank', msg, 'error');
        }
      }

      const displayDate = sortedDates[sortedDates.length - 1] || todayIST;
      setSavedSummary({
        date: displayDate,
        totalAmount: totalPaidAll,
        totalPaymentsCount: totalCount,
        customer: {
          partyKey: account.key,
          partyName: account.name,
          partyPhone: account.phone || undefined,
          totalPaid: totalPaidAll,
          balanceDueBefore: round2(account.balanceDue),
          balanceDueAfter: latestDueAfter,
          billsClearedCount: 0,
          advanceCreated: 0,
          lines: allSavedLines,
        },
      });

      const pLabel = totalCount === 1 ? 'payment' : 'payments';
      showActionToast(
        `${fmtMoney(totalPaidAll)} received`,
        `${totalCount} ${pLabel} from ${account.name}`,
        'success'
      );
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      if (!alreadyMirrored && mirrorLines.length > 0) {
        alreadyMirrored = true;
        const msg = await mirrorPaymentsToCashBank(
          { uid: realUserUid, name: realUserName || 'User' },
          mirrorLines
        );
        if (msg) {
          showActionToast('Saved, but not added to Cash & Bank', msg, 'error');
        }
      }
      setError(err?.message || 'Could not save payment. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // ============================================================================
  // SUCCESS SCREEN
  // ============================================================================
  if (savedSummary) {
    const c = savedSummary.customer;
    const pWord = savedSummary.totalPaymentsCount === 1 ? 'payment' : 'payments';
    const breakdown = c.lines
      .map((l) => `${l.mode === 'cash' ? 'Cash' : 'Bank'} ${fmtMoney(l.amount)}`)
      .join(' + ');

    let balanceSummary = 'Paid in full';
    let balanceTone = 'text-emerald-600';
    if (c.balanceDueAfter > 0.009) {
      balanceSummary = `${fmtMoney(c.balanceDueAfter)} left due`;
      balanceTone = 'text-rose-600';
    } else if (c.balanceDueAfter < -0.009) {
      balanceSummary = `${fmtMoney(Math.abs(c.balanceDueAfter))} advance`;
      balanceTone = 'text-emerald-600';
    }

    return (
      <div className="-mx-4 -my-6 sm:mx-auto sm:my-0 max-w-[640px] bg-slate-50 p-4 pb-24 space-y-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-50 active:scale-95 transition shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="text-[22px] font-extrabold text-slate-900 leading-tight truncate">
            Payments saved
          </h1>
        </div>

        <div className="bg-emerald-50 border border-emerald-200 rounded-[20px] p-4 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <p className="text-sm font-bold text-emerald-950 leading-snug min-w-0">
            Saved {savedSummary.totalPaymentsCount} {pWord} from {c.partyName},{' '}
            <span className="font-mono tabular-nums">{fmtMoney(savedSummary.totalAmount)}</span>
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-[20px] p-4 shadow-sm space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-[46px] h-[46px] rounded-xl bg-slate-100 text-slate-800 text-sm font-extrabold flex items-center justify-center shrink-0">
                {getInitials(c.partyName)}
              </div>
              <div className="min-w-0">
                <p className="text-[17px] font-bold text-slate-900 truncate">{c.partyName}</p>
                <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5 break-words">
                  {breakdown}
                </p>
              </div>
            </div>
            <div className="text-right shrink-0">
              <p className="text-base font-extrabold font-mono tabular-nums text-emerald-700">
                {fmtMoney(c.totalPaid)}
              </p>
              <p className={`text-[11px] font-semibold font-mono tabular-nums mt-0.5 ${balanceTone}`}>
                {balanceSummary}
              </p>
            </div>
          </div>

          <a
            href={buildWhatsAppReceiptUrl(c, savedSummary.date)}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full py-3 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] text-white text-sm font-bold flex items-center justify-center gap-2 transition shadow-sm"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Send receipt on WhatsApp</span>
          </a>
        </div>

        <button
          type="button"
          onClick={onBack}
          className="w-full h-[54px] rounded-[18px] bg-[#0f172a] hover:bg-slate-800 active:scale-[0.99] text-white text-[16px] font-bold transition cursor-pointer"
        >
          Done
        </button>
      </div>
    );
  }

  // ============================================================================
  // ENTRY PAGE
  // ============================================================================
  if (!account) {
    return (
      <div className="-mx-4 -my-6 sm:mx-auto sm:my-0 max-w-[640px] bg-slate-50 p-4 pb-24 space-y-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-50 active:scale-95 transition shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h1 className="text-[22px] font-extrabold text-slate-900 leading-tight truncate">
            Receive payment
          </h1>
        </div>
        <ErrorBox message="Customer not found." />
      </div>
    );
  }

  const dueAfter = round2(account.balanceDue - totalEntered);
  const dueAfterRounded = Math.abs(dueAfter) <= 0.009 ? 0 : dueAfter;

  const renderAccountSelect = (card: PaymentCardDraft, index: number) => (
    <label className="block">
      <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
        ACCOUNT
      </span>
      <select
        aria-label={`Payment ${index + 1} account`}
        value={card.accountId}
        onChange={(e) =>
          handleUpdateCard(card.id, {
            accountId: e.target.value,
            touchedAccount: true,
          })
        }
        className="w-full h-12 px-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
      >
        {hasCashBankAccounts ? (
          orderedAccounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {acc.name}
            </option>
          ))
        ) : (
          <>
            <option value="mode:cash">Cash</option>
            <option value="mode:bank">Bank</option>
          </>
        )}
      </select>
    </label>
  );

  const renderAmountDateRow = (card: PaymentCardDraft, index: number) => (
    <div className="grid grid-cols-2 gap-3">
      <label className="block min-w-0">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
          AMOUNT
        </span>
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400 font-mono">
            ₹
          </span>
          <input
            type="text"
            inputMode="decimal"
            value={card.amount}
            onChange={(e) =>
              handleUpdateCard(card.id, {
                amount: sanitizeAmountInput(e.target.value),
              })
            }
            placeholder="0"
            aria-label={`Payment ${index + 1} amount`}
            className="w-full h-12 pl-7 pr-3 rounded-xl border border-slate-200 bg-white text-sm font-bold font-mono tabular-nums text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
          />
        </div>
      </label>

      <label className="block min-w-0">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
          DATE
        </span>
        <input
          type="date"
          value={card.date}
          max={todayIST}
          onChange={(e) => {
            const val = e.target.value;
            if (!val) return;
            handleUpdateCard(card.id, {
              date: val > todayIST ? todayIST : val,
            });
          }}
          aria-label={`Payment ${index + 1} date`}
          className="w-full h-12 px-2.5 sm:px-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
        />
      </label>
    </div>
  );

  return (
    <div className="-mx-4 -my-6 sm:mx-auto sm:my-0 max-w-[640px] bg-slate-50 p-4 pb-24 space-y-4">
      {/* 1) Header Row */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-50 active:scale-95 transition shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h1 className="text-[22px] font-extrabold text-slate-900 leading-tight truncate">
          Receive payment
        </h1>
      </div>

      {/* 2) Card 1 */}
      <div className="bg-white rounded-[20px] border border-slate-200 p-4 space-y-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-[46px] h-[46px] rounded-xl bg-slate-100 text-slate-800 text-sm font-extrabold flex items-center justify-center shrink-0">
            {getInitials(account.name)}
          </div>
          <div className="min-w-0">
            <h2 className="text-[17px] font-bold text-slate-900 leading-snug truncate">
              {account.name}
            </h2>
            <div className="text-sm mt-0.5">
              {!trade.tradeFullyLoaded ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
              ) : account.balanceDue < -0.009 ? (
                <span className="text-slate-500">
                  Advance{' '}
                  <span className="font-mono tabular-nums font-bold text-emerald-700">
                    {fmtMoney(Math.abs(account.balanceDue))}
                  </span>
                </span>
              ) : (
                <span className="text-slate-500">
                  Due{' '}
                  <span className="font-mono tabular-nums font-bold text-rose-700">
                    {fmtMoney(Math.max(0, account.balanceDue))}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="border-t border-slate-100" />

        {renderAccountSelect(cards[0], 0)}
        {renderAmountDateRow(cards[0], 0)}
      </div>

      {/* 3) Extra Payment Cards */}
      {cards.slice(1).map((card, offsetIdx) => {
        const index = offsetIdx + 1;
        return (
          <div
            key={card.id}
            className="bg-white rounded-[20px] border border-slate-200 p-4 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                PAYMENT {index + 1}
              </span>
              <button
                type="button"
                onClick={() => handleRemoveCard(card.id)}
                aria-label={`Remove payment ${index + 1}`}
                className="w-8 h-8 -mr-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {renderAccountSelect(card, index)}
            {renderAmountDateRow(card, index)}
          </div>
        );
      })}

      {/* 4) Add Payment Button */}
      <button
        type="button"
        onClick={handleAddCard}
        className="w-full h-[56px] rounded-[20px] border-2 border-dashed border-slate-300 bg-white/70 hover:bg-white hover:border-slate-400 active:scale-[0.99] text-sm font-bold text-slate-700 flex items-center justify-center gap-2 transition cursor-pointer"
      >
        <Plus className="w-4 h-4" />
        <span>Add payment</span>
      </button>

      {/* 5) Summary Line */}
      <div className="flex items-center justify-between gap-3 px-1 text-sm font-semibold text-slate-600">
        <div>
          Total{' '}
          <span className="font-mono tabular-nums font-bold text-emerald-700">
            {fmtMoney(totalEntered)}
          </span>
        </div>
        <div className="text-right">
          {!trade.tradeFullyLoaded ? (
            <Loader2 className="w-4 h-4 animate-spin text-slate-400 ml-auto" aria-label="Loading" />
          ) : dueAfterRounded < 0 ? (
            <>
              Advance{' '}
              <span className="font-mono tabular-nums font-bold text-emerald-700">
                {fmtMoney(Math.abs(dueAfterRounded))}
              </span>
            </>
          ) : (
            <>
              Due after{' '}
              <span className="font-mono tabular-nums font-bold text-rose-700">
                {fmtMoney(dueAfterRounded)}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Validation Error */}
      {error && <ErrorBox message={error} />}

      {/* 6) Save Button */}
      <button
        type="button"
        disabled={saving || !trade.tradeFullyLoaded}
        onClick={handleSave}
        className="w-full h-[54px] rounded-[18px] bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold text-[16px] shadow-sm flex items-center justify-center gap-2 transition cursor-pointer"
      >
        {saving ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>Save</span>
          </>
        ) : (
          <span>Save</span>
        )}
      </button>
    </div>
  );
};
