import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Banknote,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  FileCheck2,
  Loader2,
  MessageCircle,
  Minus,
  Plus,
  Search,
  Smartphone,
  X,
} from 'lucide-react';
import {
  BatchCustomerPaymentInput,
  BatchCustomerPaymentSaved,
  BatchPaymentResult,
  ReceivePaymentMode,
  useTrade,
} from '../../context/TradeContext';
import { useInventory } from '../../context/InventoryContext';
import { useAuth } from '../../context/AuthContext';
import { mirrorPaymentsToCashBank, useCashBank } from '../../hooks/useCashBank';
import { istTodayISO } from '../../utils/ridesUtils';
import { formatINR, newId, round2 } from '../../utils/tradeMath';
import { CustomerAccount } from './customerKhata';
import { getInitials } from './CustomerAccountPage';
import { ErrorBox } from './TradeUI';

interface PaymentLineDraft {
  id: string;
  mode: ReceivePaymentMode;
  amount: string;
  ref: string;
}

interface PartyCardDraft {
  customerKey: string;
  lines: PaymentLineDraft[];
}

interface Props {
  initialCustomerKey?: string | null;
  customerAccounts: CustomerAccount[];
  onBack: () => void;
}

const MODE_ORDER: ReceivePaymentMode[] = ['cash', 'upi', 'bank', 'cheque'];

const MODE_META: Record<
  ReceivePaymentMode,
  {
    label: string;
    shortUpper: string;
    refPlaceholder?: string;
    refRequired?: boolean;
    Icon: React.FC<{ className?: string }>;
  }
> = {
  cash: {
    label: 'Cash',
    shortUpper: 'CASH',
    Icon: Banknote,
  },
  upi: {
    label: 'UPI',
    shortUpper: 'UPI',
    refPlaceholder: 'UPI ref no. (optional)',
    Icon: Smartphone,
  },
  bank: {
    label: 'Bank',
    shortUpper: 'BANK',
    refPlaceholder: 'UTR no. (optional)',
    Icon: Building2,
  },
  cheque: {
    label: 'Cheque',
    shortUpper: 'CHEQUE',
    refPlaceholder: 'Cheque no. and date',
    refRequired: true,
    Icon: FileCheck2,
  },
};

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const fmtMoney = (n: number): string => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};

function formatDayMonth(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const day = Number(parts[2]);
  const monthIdx = Number(parts[1]) - 1;
  if (!Number.isFinite(day) || monthIdx < 0 || monthIdx > 11) return isoDate;
  return `${day} ${MONTHS_SHORT[monthIdx]}`;
}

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

function nextUnusedMode(lines: PaymentLineDraft[]): ReceivePaymentMode {
  const used = new Set(lines.map((l) => l.mode));
  for (const m of MODE_ORDER) {
    if (!used.has(m)) return m;
  }
  return 'cash';
}

function createEmptyLine(mode: ReceivePaymentMode = 'cash'): PaymentLineDraft {
  return { id: newId(), mode, amount: '', ref: '' };
}

function buildWhatsAppReceiptUrl(customer: BatchCustomerPaymentSaved, isoDate: string): string {
  const dateText = formatDayMonthYear(isoDate);
  const modeLines = customer.lines.map((l) => {
    const label = MODE_META[l.mode]?.label || l.mode;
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

export const ReceivePaymentsPage: React.FC<Props> = ({
  initialCustomerKey,
  customerAccounts,
  onBack,
}) => {
  const trade = useTrade();
  const { showActionToast } = useInventory();
  const { permissions, realUserUid, realUserName } = useAuth();

  useEffect(() => {
    trade.loadAllTrade();
  }, [trade.loadAllTrade]);
  const cashBank = useCashBank(Boolean(permissions.canManageCashBank));
  const cashAccounts = cashBank.accounts.filter((a) => a.type === 'cash');
  const bankAccounts = cashBank.accounts.filter((a) => a.type !== 'cash');
  const [cashAccountId, setCashAccountId] = useState<string>('');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  // Default to the first account of each kind once they load (blank = do not add to Cash & Bank)
  useEffect(() => {
    setCashAccountId((v) => v || cashAccounts[0]?.id || '');
    setBankAccountId((v) => v || bankAccounts[0]?.id || '');
  }, [cashBank.accounts.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const todayIST = useMemo(() => istTodayISO(), []);
  const [date, setDate] = useState<string>(() => istTodayISO());
  const [cards, setCards] = useState<PartyCardDraft[]>(() => {
    if (initialCustomerKey) {
      return [{ customerKey: initialCustomerKey, lines: [createEmptyLine('cash')] }];
    }
    return [];
  });
  const [pickerOpen, setPickerOpen] = useState<boolean>(() => !initialCustomerKey);
  const [search, setSearch] = useState('');
  const [openModePickerKey, setOpenModePickerKey] = useState<string | null>(null);
  const [attemptedSave, setAttemptedSave] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedResult, setSavedResult] = useState<BatchPaymentResult | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);

  const accountByKey = useMemo(() => {
    const m = new Map<string, CustomerAccount>();
    for (const c of customerAccounts) m.set(c.key, c);
    return m;
  }, [customerAccounts]);

  // Keep valid cards if accounts load/update
  const activeCards = useMemo(
    () =>
      cards
        .map((card) => ({ card, account: accountByKey.get(card.customerKey) }))
        .filter((x): x is { card: PartyCardDraft; account: CustomerAccount } => Boolean(x.account)),
    [cards, accountByKey]
  );

  const addedKeys = useMemo(() => new Set(cards.map((c) => c.customerKey)), [cards]);

  useEffect(() => {
    if (pickerOpen && !savedResult) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
  }, [pickerOpen, savedResult]);

  // Available customers for search (exclude already added; sort by due desc then name)
  const searchableCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = search.replace(/\D/g, '');
    return customerAccounts
      .filter((c) => !addedKeys.has(c.key))
      .filter((c) => {
        if (!q) return true;
        if (c.name.toLowerCase().includes(q)) return true;
        if (c.city && c.city.toLowerCase().includes(q)) return true;
        if (c.address && c.address.toLowerCase().includes(q)) return true;
        if (qDigits && c.phone && c.phone.replace(/\D/g, '').includes(qDigits)) return true;
        if (c.phone && c.phone.toLowerCase().includes(q)) return true;
        return false;
      })
      .sort((a, b) => {
        const aDue = a.balanceDue > 0.009 ? a.balanceDue : -1;
        const bDue = b.balanceDue > 0.009 ? b.balanceDue : -1;
        if (bDue !== aDue) return bDue - aDue;
        return a.name.localeCompare(b.name);
      });
  }, [customerAccounts, addedKeys, search]);

  // Live totals across all cards & lines
  const summary = useMemo(() => {
    const byMode: Record<ReceivePaymentMode, number> = {
      cash: 0,
      upi: 0,
      bank: 0,
      cheque: 0,
    };
    let grandTotal = 0;
    let partiesWithAmount = 0;
    let paymentsCount = 0;

    for (const { card } of activeCards) {
      let partySum = 0;
      for (const line of card.lines) {
        const amt = parseAmount(line.amount);
        if (amt > 0.009) {
          partySum = round2(partySum + amt);
          byMode[line.mode] = round2(byMode[line.mode] + amt);
          grandTotal = round2(grandTotal + amt);
          paymentsCount += 1;
        }
      }
      if (partySum > 0.009) partiesWithAmount += 1;
    }

    return { byMode, grandTotal, partiesWithAmount, paymentsCount };
  }, [activeCards]);

  // Validation state (shown inline after user clicks Save)
  const validation = useMemo(() => {
    const emptyPartyKeys = new Set<string>();
    const missingChequeLineIds = new Set<string>();

    for (const { card } of activeCards) {
      let partyTotal = 0;
      for (const line of card.lines) {
        const amt = parseAmount(line.amount);
        if (amt > 0.009) {
          partyTotal = round2(partyTotal + amt);
          if (line.mode === 'cheque' && !line.ref.trim()) {
            missingChequeLineIds.add(line.id);
          }
        }
      }
      if (partyTotal <= 0.009) {
        emptyPartyKeys.add(card.customerKey);
      }
    }

    return {
      emptyPartyKeys,
      missingChequeLineIds,
      hasErrors: emptyPartyKeys.size > 0 || missingChequeLineIds.size > 0,
    };
  }, [activeCards]);

  const handleAddCustomer = (customerKey: string) => {
    setCards((prev) => {
      if (prev.some((c) => c.customerKey === customerKey)) return prev;
      return [...prev, { customerKey, lines: [createEmptyLine('cash')] }];
    });
    setSearch('');
    setPickerOpen(false);
    setSaveError(null);
  };

  const handleRemoveCustomer = (customerKey: string) => {
    setCards((prev) => {
      const next = prev.filter((c) => c.customerKey !== customerKey);
      if (next.length === 0) setPickerOpen(true);
      return next;
    });
    setOpenModePickerKey(null);
    setSaveError(null);
  };

  const handleUpdateLine = (
    customerKey: string,
    lineId: string,
    patch: Partial<PaymentLineDraft>
  ) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.customerKey !== customerKey) return c;
        return {
          ...c,
          lines: c.lines.map((l) => (l.id === lineId ? { ...l, ...patch } : l)),
        };
      })
    );
    setSaveError(null);
  };

  const handleAddSplitLine = (customerKey: string) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.customerKey !== customerKey) return c;
        const nextMode = nextUnusedMode(c.lines);
        return { ...c, lines: [...c.lines, createEmptyLine(nextMode)] };
      })
    );
    setOpenModePickerKey(null);
  };

  const handleRemoveLine = (customerKey: string, lineId: string) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.customerKey !== customerKey) return c;
        if (c.lines.length <= 1) return c;
        return { ...c, lines: c.lines.filter((l) => l.id !== lineId) };
      })
    );
    setOpenModePickerKey(null);
  };

  const handleDateChange = (raw: string) => {
    if (!raw) return;
    setDate(raw > todayIST ? todayIST : raw);
  };

  const handleSave = async () => {
    if (saving || savingRef.current || !trade.tradeFullyLoaded) return;
    setAttemptedSave(true);
    setSaveError(null);
    setOpenModePickerKey(null);

    if (summary.grandTotal <= 0.009 || activeCards.length === 0) return;
    if (validation.hasErrors) return;

    const groups: BatchCustomerPaymentInput[] = activeCards.map(({ card, account }) => ({
      savedCustomerId: account.savedCustomerId,
      partyKey: account.key,
      partyName: account.name,
      partyPhone: account.phone || undefined,
      unpaidSaleIds: account.unpaidBills.map((b) => b.id),
      balanceDueBefore: account.balanceDue,
      lines: card.lines
        .map((l) => {
          const amt = parseAmount(l.amount);
          return {
            id: l.id,
            mode: l.mode,
            amount: amt,
            ref: l.ref.trim() || undefined,
            note: formatPaymentNote(l.mode, l.ref),
          };
        })
        .filter((l) => l.amount > 0.009),
    }));

    savingRef.current = true;
    setSaving(true);
    try {
      const result = await trade.recordBatchCustomerPayments({ date, groups });
      setSavedResult(result);
      // Also show the money in Cash & Bank (cash lines -> cash account, every other mode -> bank account)
      const mirror = groups.flatMap((g) =>
        g.lines.flatMap((l) => {
          const accountId = l.mode === 'cash' ? cashAccountId : bankAccountId;
          if (!accountId) return [];
          return [{
            accountId,
            date,
            kind: 'in' as const,
            amount: l.amount,
            title: g.partyName,
            note: l.note || '',
            linkType: 'customer_payment' as const,
            linkId: l.id,
          }];
        })
      );
      if (mirror.length > 0) {
        const msg = await mirrorPaymentsToCashBank({ uid: realUserUid, name: realUserName || 'User' }, mirror);
        if (msg) showActionToast('Saved, but not added to Cash & Bank', msg, 'error');
      }
      const pLabel = result.totalPaymentsCount === 1 ? 'payment' : 'payments';
      const cLabel = result.customers.length === 1 ? 'party' : 'parties';
      showActionToast(
        `${fmtMoney(result.totalAmount)} received`,
        `${result.totalPaymentsCount} ${pLabel} from ${result.customers.length} ${cLabel}`,
        'success'
      );
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setSaveError(err?.message || 'Could not save payments. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleResetForMore = () => {
    setSavedResult(null);
    setCards([]);
    setPickerOpen(true);
    setSearch('');
    setAttemptedSave(false);
    setSaveError(null);
    setOpenModePickerKey(null);
    setDate(istTodayISO());
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const isToday = date === todayIST;

  // ============================================================================
  // SUCCESS VIEW (AFTER SAVING)
  // ============================================================================
  if (savedResult) {
    const pWord = savedResult.totalPaymentsCount === 1 ? 'payment' : 'payments';
    const cWord = savedResult.customers.length === 1 ? 'party' : 'parties';

    return (
      <div className="max-w-2xl mx-auto pb-24 space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back"
              className="w-9 h-9 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-50 active:scale-95 transition shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-lg font-extrabold text-slate-900 leading-tight truncate">
                Payments saved
              </h1>
              <p className="text-xs text-slate-500 truncate">
                {formatDayMonthYear(savedResult.date)}
              </p>
            </div>
          </div>
        </div>

        {/* Green confirmation banner */}
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 mt-0.5">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-emerald-950 leading-snug">
              Saved {savedResult.totalPaymentsCount} {pWord} from {savedResult.customers.length} {cWord},{' '}
              <span className="font-mono tabular-nums">{fmtMoney(savedResult.totalAmount)}</span>
            </p>
            <p className="text-xs text-emerald-800/80 mt-1">
              Oldest bills cleared first. Send each party their receipt on WhatsApp below.
            </p>
          </div>
        </div>

        {/* One card per customer */}
        <div className="space-y-3">
          {savedResult.customers.map((c) => {
            const breakdown = c.lines
              .map((l) => `${MODE_META[l.mode].label} ${fmtMoney(l.amount)}`)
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
              <div
                key={c.partyKey}
                className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-slate-900 text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                      {getInitials(c.partyName)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">{c.partyName}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5 break-words">
                        {breakdown}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-base font-extrabold font-mono tabular-nums text-emerald-600">
                      {fmtMoney(c.totalPaid)}
                    </p>
                    <p className={`text-[11px] font-semibold font-mono tabular-nums mt-0.5 ${balanceTone}`}>
                      {balanceSummary}
                    </p>
                  </div>
                </div>

                {/* Ref details if any */}
                {c.lines.some((l) => l.note) && (
                  <div className="text-[11px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2 space-y-0.5">
                    {c.lines
                      .filter((l) => l.note)
                      .map((l) => (
                        <div key={l.id} className="truncate">
                          <span className="font-semibold text-slate-700">{MODE_META[l.mode].label}:</span>{' '}
                          {l.note}
                        </div>
                      ))}
                  </div>
                )}

                <a
                  href={buildWhatsAppReceiptUrl(c, savedResult.date)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-xs font-bold flex items-center justify-center gap-2 transition shadow-sm"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Send receipt on WhatsApp</span>
                </a>
              </div>
            );
          })}
        </div>

        {/* Bottom action buttons */}
        <div className="grid grid-cols-2 gap-3 pt-2">
          <button
            type="button"
            onClick={handleResetForMore}
            className="py-3 px-4 rounded-2xl bg-white border border-slate-200 hover:bg-slate-50 active:scale-[0.99] text-slate-800 text-sm font-bold transition cursor-pointer"
          >
            Receive more
          </button>
          <button
            type="button"
            onClick={onBack}
            className="py-3 px-4 rounded-2xl bg-[#0f172a] hover:bg-slate-800 active:scale-[0.99] text-white text-sm font-bold transition cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    );
  }

  // ============================================================================
  // MAIN ENTRY PAGE
  // ============================================================================
  const activePartyWord = summary.partiesWithAmount === 1 ? 'party' : 'parties';
  const activePaymentWord = summary.paymentsCount === 1 ? 'payment' : 'payments';

  return (
    <div className="max-w-2xl mx-auto pb-28 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="w-9 h-9 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-700 hover:bg-slate-50 active:scale-95 transition shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-extrabold text-slate-900 leading-tight truncate">
              Receive payments
            </h1>
            <p className="text-xs text-slate-500 truncate">Many parties, one save</p>
          </div>
        </div>

        {/* Date picker button (IST, today or earlier) */}
        <label
          onClick={() => {
            try {
              (dateInputRef.current as any)?.showPicker?.();
            } catch {
              // Browser opens native date picker via label click
            }
          }}
          className="relative inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-800 shadow-xs shrink-0 cursor-pointer select-none"
        >
          <Calendar className="w-3.5 h-3.5 text-slate-500" />
          <span>{formatDayMonth(date)}</span>
          <input
            ref={dateInputRef}
            type="date"
            value={date}
            max={todayIST}
            onChange={(e) => handleDateChange(e.target.value)}
            aria-label="Payment date"
            className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
          />
        </label>
      </div>

      {/* Navy Summary Card */}
      <div className="bg-[#0f172a] text-white rounded-2xl p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            {isToday ? "TODAY'S COLLECTION" : `COLLECTION · ${formatDayMonth(date).toUpperCase()}`}
          </span>
          <span className="text-xs font-medium text-slate-400">
            {summary.partiesWithAmount} {activePartyWord} · {summary.paymentsCount} {activePaymentWord}
          </span>
        </div>

        <div className="mt-1.5 text-3xl font-extrabold font-mono tabular-nums tracking-tight text-white">
          {fmtMoney(summary.grandTotal)}
        </div>

        <div className="grid grid-cols-4 gap-2 mt-4">
          {MODE_ORDER.map((mode) => {
            const val = summary.byMode[mode];
            const hasVal = val > 0.009;
            return (
              <div
                key={mode}
                className="rounded-xl bg-white/[0.06] border border-white/[0.08] px-2 py-2 min-w-0"
              >
                <div className="text-[10px] font-bold tracking-wider text-slate-400">
                  {MODE_META[mode].shortUpper}
                </div>
                <div
                  className={`mt-0.5 text-[11px] sm:text-xs font-bold font-mono tabular-nums truncate ${
                    hasVal ? 'text-white' : 'text-slate-500'
                  }`}
                >
                  {hasVal ? fmtMoney(val) : '–'}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {saveError && <ErrorBox message={saveError} />}

      {permissions.canManageCashBank && cashBank.accounts.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2">
          <div className="text-[11px] font-bold tracking-wider text-slate-500 uppercase">Add to Cash &amp; Bank</div>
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

      {/* Customer Payment Cards */}
      {activeCards.length > 0 && (
        <div className="space-y-3">
          {activeCards.map(({ card, account }) => {
            const partyEntered = round2(
              card.lines.reduce((acc, l) => acc + parseAmount(l.amount), 0)
            );
            const dueAmount = Math.max(0, round2(account.balanceDue));
            const diff = round2(dueAmount - partyEntered);
            const hasEmptyPartyErr = attemptedSave && validation.emptyPartyKeys.has(card.customerKey);

            let statusEl: React.ReactNode;
            if (!trade.tradeFullyLoaded) {
              statusEl = <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" aria-label="Loading" />;
            } else if (partyEntered <= 0.009) {
              statusEl = (
                <span className="text-xs font-medium text-slate-400">Nothing entered yet</span>
              );
            } else if (dueAmount > 0.009 && Math.abs(diff) <= 0.009) {
              statusEl = (
                <span className="text-xs font-bold text-emerald-600 inline-flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  Paid in full
                </span>
              );
            } else if (diff > 0.009) {
              statusEl = (
                <span className="text-xs font-bold text-rose-600 font-mono tabular-nums">
                  {fmtMoney(diff)} left
                </span>
              );
            } else {
              statusEl = (
                <span className="text-xs font-bold text-emerald-600 inline-flex items-center gap-1">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    <span className="font-mono tabular-nums">{fmtMoney(Math.abs(diff))}</span> kept as advance
                  </span>
                </span>
              );
            }

            return (
              <div
                key={card.customerKey}
                className={`bg-white rounded-2xl p-3.5 shadow-sm border transition ${
                  hasEmptyPartyErr ? 'border-rose-300 ring-1 ring-rose-200' : 'border-slate-200'
                }`}
              >
                {/* Top Row: Avatar, Name, Due, Remove */}
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-800 text-xs font-extrabold flex items-center justify-center shrink-0 border border-slate-200/80">
                      {getInitials(account.name)}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold text-slate-900 leading-snug truncate">
                        {account.name}
                      </h2>
                      <div className="text-xs mt-0.5">
                        {!trade.tradeFullyLoaded ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
                        ) : account.balanceDue > 0.009 ? (
                          <span className="text-slate-500">
                            Due{' '}
                            <span className="font-mono tabular-nums font-bold text-rose-600">
                              {fmtMoney(account.balanceDue)}
                            </span>
                          </span>
                        ) : account.balanceDue < -0.009 ? (
                          <span className="text-slate-500">
                            Advance{' '}
                            <span className="font-mono tabular-nums font-bold text-emerald-600">
                              {fmtMoney(Math.abs(account.balanceDue))}
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-400 font-medium">Settled</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRemoveCustomer(card.customerKey)}
                    aria-label={`Remove ${account.name}`}
                    className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center shrink-0 transition cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Payment Lines */}
                <div className="mt-3 space-y-2.5">
                  {card.lines.map((line) => {
                    const meta = MODE_META[line.mode];
                    const ModeIcon = meta.Icon;
                    const pickerKey = `${card.customerKey}:${line.id}`;
                    const isPickerOpen = openModePickerKey === pickerKey;
                    const missingChequeErr =
                      attemptedSave && validation.missingChequeLineIds.has(line.id);

                    return (
                      <div key={line.id} className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          {/* Mode Picker Button */}
                          <button
                            type="button"
                            onClick={() =>
                              setOpenModePickerKey(isPickerOpen ? null : pickerKey)
                            }
                            className={`h-11 px-2.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                              isPickerOpen
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            <ModeIcon className="w-3.5 h-3.5 shrink-0" />
                            <span>{meta.label}</span>
                            <ChevronDown
                              className={`w-3.5 h-3.5 opacity-70 transition-transform ${
                                isPickerOpen ? 'rotate-180' : ''
                              }`}
                            />
                          </button>

                          {/* Amount Input */}
                          <div className="relative flex-1 min-w-0">
                            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400 font-mono">
                              ₹
                            </span>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.amount}
                              onChange={(e) =>
                                handleUpdateLine(card.customerKey, line.id, {
                                  amount: sanitizeAmountInput(e.target.value),
                                })
                              }
                              placeholder="0"
                              aria-label={`${account.name} ${meta.label} amount`}
                              className="w-full h-11 pl-7 pr-3 rounded-xl border border-slate-200 bg-white text-sm font-bold font-mono tabular-nums text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
                            />
                          </div>

                          {/* Remove Line Button (when > 1 line) */}
                          {card.lines.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveLine(card.customerKey, line.id)}
                              aria-label="Remove payment line"
                              className="w-10 h-11 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 flex items-center justify-center shrink-0 transition cursor-pointer"
                            >
                              <Minus className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {/* Inline Mode Selector Buttons */}
                        {isPickerOpen && (
                          <div className="grid grid-cols-4 gap-1.5 p-1.5 rounded-xl bg-slate-100 border border-slate-200">
                            {MODE_ORDER.map((m) => {
                              const mMeta = MODE_META[m];
                              const MIcon = mMeta.Icon;
                              const selected = m === line.mode;
                              return (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => {
                                    handleUpdateLine(card.customerKey, line.id, {
                                      mode: m,
                                      ref: m === 'cash' ? '' : line.mode === m ? line.ref : '',
                                    });
                                    setOpenModePickerKey(null);
                                  }}
                                  className={`py-2 px-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition cursor-pointer ${
                                    selected
                                      ? 'bg-slate-900 text-white shadow-xs'
                                      : 'bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  <MIcon className="w-3.5 h-3.5 shrink-0" />
                                  <span>{mMeta.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Mode-Specific Reference Input */}
                        {meta.refPlaceholder && (
                          <div>
                            <input
                              type="text"
                              value={line.ref}
                              onChange={(e) =>
                                handleUpdateLine(card.customerKey, line.id, { ref: e.target.value })
                              }
                              placeholder={meta.refPlaceholder}
                              className={`w-full h-9 px-3 rounded-xl border text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                                missingChequeErr
                                  ? 'border-rose-400 bg-rose-50/40 focus:ring-rose-200 focus:border-rose-500'
                                  : 'border-slate-200 bg-slate-50/70 focus:bg-white focus:ring-slate-900/10 focus:border-slate-400'
                              }`}
                            />
                            {missingChequeErr && (
                              <p className="text-[11px] font-semibold text-rose-600 mt-1">
                                Enter cheque no. and date
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Party-level Validation Error */}
                {hasEmptyPartyErr && (
                  <p className="text-xs font-semibold text-rose-600 mt-2.5">
                    Enter an amount or remove this party
                  </p>
                )}

                {/* Bottom Row: Status + Split Button */}
                <div className="flex items-center justify-between gap-2 pt-2.5 mt-3 border-t border-slate-100">
                  <div className="min-w-0">{statusEl}</div>
                  <button
                    type="button"
                    onClick={() => handleAddSplitLine(card.customerKey)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800 shrink-0 transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Split</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Inline Customer Search OR Dashed "+ Add another party" Button */}
      {pickerOpen ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900">
              {activeCards.length === 0 ? 'Choose a party' : 'Add another party'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setPickerOpen(false);
                setSearch('');
              }}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg hover:bg-slate-100 transition cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search party by name, phone or city..."
              className="w-full h-10 pl-9 pr-8 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-400"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 -mx-1 px-1">
            {searchableCustomers.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                {search.trim()
                  ? 'No matching parties found'
                  : customerAccounts.length === addedKeys.size
                    ? 'All parties are already on this page'
                    : 'No parties found'}
              </div>
            ) : (
              searchableCustomers.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => handleAddCustomer(c.key)}
                  className="w-full py-2.5 px-2 rounded-xl hover:bg-slate-50 active:bg-slate-100 flex items-center justify-between gap-3 text-left transition cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-center shrink-0">
                      {getInitials(c.name)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">{c.name}</p>
                      {(c.phone || c.city) && (
                        <p className="text-[11px] text-slate-500 truncate">
                          {[c.phone, c.city].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {!trade.tradeFullyLoaded ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400 ml-auto" aria-label="Loading" />
                    ) : c.balanceDue > 0.009 ? (
                      <>
                        <p className="text-xs font-bold font-mono tabular-nums text-rose-600">
                          Due {fmtMoney(c.balanceDue)}
                        </p>
                        {c.unpaidBillsCount > 0 && (
                          <p className="text-[11px] text-slate-500">{c.unpaidBillsCount} unpaid</p>
                        )}
                      </>
                    ) : c.balanceDue < -0.009 ? (
                      <p className="text-xs font-bold font-mono tabular-nums text-emerald-600">
                        Adv {fmtMoney(Math.abs(c.balanceDue))}
                      </p>
                    ) : (
                      <p className="text-xs font-medium text-slate-400">Settled</p>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="w-full py-3.5 px-4 rounded-2xl border-2 border-dashed border-slate-300 bg-white/70 hover:bg-white hover:border-slate-400 active:scale-[0.99] text-sm font-bold text-slate-700 flex items-center justify-center gap-1.5 transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{activeCards.length === 0 ? 'Add party' : 'Add another party'}</span>
        </button>
      )}

      {/* Save Button + Helper Note */}
      <div className="pt-1 space-y-2">
        <button
          type="button"
          disabled={saving || !trade.tradeFullyLoaded || summary.grandTotal <= 0.009}
          onClick={handleSave}
          className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white font-extrabold text-sm shadow-sm flex items-center justify-center gap-2 transition cursor-pointer"
        >
          {saving ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Saving…</span>
            </>
          ) : summary.grandTotal > 0.009 ? (
            <span>
              Save {summary.paymentsCount} {activePaymentWord} ·{' '}
              <span className="font-mono tabular-nums">{fmtMoney(summary.grandTotal)}</span>
            </span>
          ) : (
            <span>Save payments</span>
          )}
        </button>
        <p className="text-center text-xs text-slate-500">
          Each party gets its own receipt on WhatsApp
        </p>
      </div>
    </div>
  );
};
