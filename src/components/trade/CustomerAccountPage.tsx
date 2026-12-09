import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  FileText,
  Loader2,
  MessageCircle,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  Trash2,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useInventory } from '../../context/InventoryContext';
import { useTrade } from '../../context/TradeContext';
import { syncCashEntryFromPayment, useCashBank } from '../../hooks/useCashBank';
import { CashAccount, CashEntry, CustomerAdvance, PartyInfo, PaymentEntry, PaymentMode, Sale, SalesReturn } from '../../types/inventory';
import { checkCustomerGroupAmountEditable } from '../../utils/customerPaymentRealloc';
import { findLinkedPayment } from '../cashbank/paymentLinkMatch';
import { CustomerAccount, KhataEntry, getCustomerKey, customerNameKey, customerPhoneKey } from './customerKhata';
import { CustomerAppCard } from './CustomerAppCard';
import { formatINR, moneyPosition, round2, todayISODate } from '../../utils/tradeMath';
import { billRefMapper, customerStatementPdf, saleBillNumber } from '../../utils/tradeDocuments';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { formatShortDate } from '../../utils/numberFormat';
import { canChangeEntry, formatLockReason } from '../../utils/changeWindow';
import {
  ErrorBox,
  Field,
  InfoBox,
  OpeningBalanceField,
  PrimaryButton,
  Sheet,
  fmtDate,
  inputCls,
} from './TradeUI';

interface CustomerAccountPageProps {
  account: CustomerAccount;
  canRecordPayments: boolean;
  canCreateSales: boolean;
  canEditPayments: boolean;
  canDeletePayments: boolean;
  onBack: () => void;
  onOpenInvoice: (saleId: string) => void;
  onReceivePayment: () => void;
  onNewSaleForCustomer: (party: PartyInfo) => void;
  onError: (msg: string) => void;
  canEditCustomer?: boolean;
  onCustomerKeyChange?: (newKey: string) => void;
  otherCustomerNames?: string[];
  otherCustomerPhones?: { name: string; phone: string }[];
}

export function getInitials(name: string): string {
  const words = (name || 'C').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'C';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

// Ledger date as dd-mm-yy (e.g. 18-11-26)
const fmtDDMMYY = (iso?: string): string => {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  if (isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
};

const fmtShortDate = (iso?: string): string => {
  if (!iso) return '';
  return formatShortDate(iso, true);
};

const fmtCompactMoney = (n: number): string => {
  const v = round2(n);
  return '₹' + v.toLocaleString('en-IN', {
    minimumFractionDigits: v % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
};

// Table amounts: no ₹ sign so full amounts fit on phone screens
const fmtTableMoney = (n: number): string => {
  const v = round2(n);
  return v.toLocaleString('en-IN', {
    minimumFractionDigits: v % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
};

const fmtPartyBalanceText = (n: number): string => {
  const v = round2(n);
  if (v < -0.009) return `Advance ${fmtCompactMoney(-v)}`;
  return fmtCompactMoney(Math.max(0, v));
};

const buildWhatsAppPhone = (phone: string): string => {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  return digits;
};

const EDIT_PAYMENT_MODES: { id: PaymentMode; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: 'bank', label: 'Bank' },
  { id: 'cheque', label: 'Cheque' },
];

type PaymentTarget =
  | {
      kind: 'sale_payment';
      sale: Sale;
      payment: PaymentEntry;
      amount: number;
      mode: PaymentMode;
      date: string;
      note: string;
    }
  | {
      kind: 'advance';
      advance: CustomerAdvance;
      amount: number;
      mode: PaymentMode;
      date: string;
      note: string;
    };

type PaymentGroupPayload = {
  salePayments: { sale: Sale; payment: PaymentEntry }[];
  advance?: CustomerAdvance;
};

function groupFromRow(row: KhataEntry): PaymentGroupPayload | null {
  if (row.kind !== 'payment') return null;
  const sp = row.paymentGroup && row.paymentGroup.length ? row.paymentGroup : [];
  if (sp.length === 0 && !row.paymentAdvance) return null;
  return { salePayments: sp, advance: row.paymentAdvance };
}

function targetFromRow(row: KhataEntry): PaymentTarget | null {
  if (row.kind === 'payment' && row.sale && row.paymentEntry) {
    return {
      kind: 'sale_payment',
      sale: row.sale,
      payment: row.paymentEntry,
      amount: round2(row.paymentEntry.amount || 0),
      mode: row.paymentEntry.mode || 'cash',
      date: (row.paymentEntry.date || todayISODate()).slice(0, 10),
      note: row.paymentEntry.note || '',
    };
  }
  if (row.kind === 'advance' && row.advance) {
    return {
      kind: 'advance',
      advance: row.advance,
      amount: round2(row.advance.amount || 0),
      mode: row.advance.mode || 'cash',
      date: (row.advance.date || todayISODate()).slice(0, 10),
      note: row.advance.note || '',
    };
  }
  return null;
}

export const CustomerAccountPage: React.FC<CustomerAccountPageProps> = ({
  account,
  canRecordPayments,
  canCreateSales,
  canEditPayments,
  canDeletePayments,
  onBack,
  onOpenInvoice,
  onReceivePayment,
  onNewSaleForCustomer,
  onError,
  canEditCustomer,
  onCustomerKeyChange,
  otherCustomerNames = [],
  otherCustomerPhones = [],
}) => {
  const { permissions, role, realUserUid } = useAuth();
  const { showActionToast } = useInventory();
  const canCashBank = Boolean(permissions.canManageCashBank);
  const { accounts: cashAccounts, entries: cashEntries } = useCashBank(canCashBank);

  const {
    sales,
    customerAdvances,
    salesReturns,
    editSalePayment,
    deleteSalePayment,
    editCustomerAdvance,
    deleteCustomerAdvance,
    editCustomerPaymentGroup,
    updateCustomerDetails,
    loadAllTrade,
    tradeFullyLoaded,
  } = useTrade();

  // Keep the payment's Cash & Bank entry in step (only when this user can see Cash & Bank)
  const syncCashBank = async (
    groupId: string | undefined,
    change: { date?: string; amountDelta?: number; accountId?: string; entryId?: string }
  ) => {
    if ((!groupId && !change.entryId) || !canCashBank) return;
    const msg = await syncCashEntryFromPayment('customer_payment', groupId || '', change);
    if (msg) showActionToast('Payment changed, but Cash & Bank was not updated', msg, 'error');
  };

  const findCashEntryForGroup = (
    salePayments: { sale: Sale; payment: PaymentEntry }[],
    advance?: CustomerAdvance
  ): CashEntry | null => {
    if (!canCashBank || cashEntries.length === 0) return null;
    const gids = [
      ...salePayments.map((x) => x.payment.groupId),
      advance?.groupId,
    ].filter(Boolean) as string[];
    const uniqueGid = gids.length > 0 && gids.every((g) => g === gids[0]) ? gids[0] : undefined;
    if (uniqueGid) {
      const byId = cashEntries.filter(
        (e) => e.linkType === 'customer_payment' && e.linkId === uniqueGid
      );
      if (byId.length === 1) return byId[0];
      if (byId.length > 1) return null;
    }

    // Fallback: link only when a single Cash & Bank entry maps 1:1 to this exact payment group
    const targetSalePayIds = new Set(salePayments.map((x) => `${x.sale.id}:${x.payment.id}`));
    const targetAdvId = advance?.id || '';
    const matchedEntries: CashEntry[] = [];
    for (const ce of cashEntries) {
      if (ce.source !== 'payment' || ce.kind !== 'in') continue;
      const linked = findLinkedPayment(ce, {
        sales,
        customerAdvances,
        salesReturns,
        cashEntries,
      });
      if (!linked || linked.kind !== 'customer') continue;
      if (linked.advances.length > 1) continue;
      const linkedAdvId = linked.advances[0]?.id || '';
      if (linkedAdvId !== targetAdvId) continue;
      const linkedSalePayIds = new Set(
        linked.salePayments.map((x) => `${x.sale.id}:${x.payment.id}`)
      );
      if (linkedSalePayIds.size !== targetSalePayIds.size) continue;
      let allMatch = true;
      for (const k of targetSalePayIds) {
        if (!linkedSalePayIds.has(k)) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) matchedEntries.push(ce);
    }
    return matchedEntries.length === 1 ? matchedEntries[0] : null;
  };

  useEffect(() => {
    loadAllTrade();
  }, [loadAllTrade]);

  const [sharingPdf, setSharingPdf] = useState(false);
  const [editCustomerOpen, setEditCustomerOpen] = useState(false);

  // Floating ⋮ menu state
  const [menuState, setMenuState] = useState<{
    rowId: string;
    target: PaymentTarget | null;
    group?: PaymentGroupPayload | null;
    top: number;
    right: number;
  } | null>(null);

  // Edit / Remove sheets
  const [editingTarget, setEditingTarget] = useState<PaymentTarget | null>(null);
  const [editingGroup, setEditingGroup] = useState<PaymentGroupPayload | null>(null);
  const [removingTarget, setRemovingTarget] = useState<PaymentTarget | null>(null);
  const [removingGroup, setRemovingGroup] = useState<PaymentGroupPayload | null>(null);

  useEffect(() => {
    if (!menuState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuState(null);
    };
    const onScroll = () => {
      // Ignore the jump caused by the page lock when this menu opens
      if (document.body.style.position === 'fixed') return;
      setMenuState(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menuState]);

  const hasPhone = Boolean(account.phone && account.phone.replace(/\D/g, '').length >= 6);
  const hasBalanceDue = account.balanceDue > 0.009;
  const hasAdvanceCredit = account.balanceDue < -0.009;
  const canManagePayments = canEditPayments || canDeletePayments;

  // WhatsApp reminder URL (opens WhatsApp directly without window.open)
  // Customers see their own bill nos. (#1269), not the app's numbers (INV-2026-0122).
  const billRef = billRefMapper([
    ...account.unpaidBills,
    ...account.khataRows.map((r) => r.sale).filter((s): s is Sale => Boolean(s)),
  ]);
  const billNumbersText = account.unpaidBills
    .map((b) => saleBillNumber(b))
    .filter(Boolean)
    .map((no) => `#${no}`)
    .join(', ');
  const waAmountText = round2(account.balanceDue).toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  });
  const waMessage = `Namaste ${account.name}, your balance with Power Track is ₹${waAmountText} for bills ${billNumbersText || 'pending'}. Kindly pay. Thank you.`;
  const waPhone = buildWhatsAppPhone(account.phone);
  const waHref = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(waMessage)}`
    : `https://wa.me/?text=${encodeURIComponent(waMessage)}`;

  const handleShareStatement = async () => {
    if (sharingPdf) return;
    setSharingPdf(true);
    try {
      const blob = customerStatementPdf({ customerName: account.name, rows: account.khataRows });
      const safeName = account.name.replace(/\s+/g, '_') || 'Customer';
      await shareOrDownloadPdf(
        blob,
        `Statement_${safeName}.pdf`,
        `${account.name} — Khata Statement`,
        'share'
      );
    } catch (e: any) {
      onError(e?.message || 'Could not generate statement PDF.');
    } finally {
      setSharingPdf(false);
    }
  };

  const openMenuForRow = (e: React.MouseEvent<HTMLButtonElement>, row: KhataEntry) => {
    e.stopPropagation();
    const target = targetFromRow(row);
    const group = groupFromRow(row);
    if (!target && !group) return;
    if (menuState?.rowId === row.id) {
      setMenuState(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuHeight = (canEditPayments ? 40 : 0) + (canDeletePayments ? 40 : 0) + 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow < menuHeight + 16
        ? Math.max(8, rect.top - menuHeight - 4)
        : rect.bottom + 4;
    const right = Math.max(8, window.innerWidth - rect.right);
    setMenuState({ rowId: row.id, target, group, top, right });
  };

  return (
    <div className="space-y-4 max-w-3xl mx-auto pb-8">
      {/* Back Link */}
      <div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-indigo-600 transition cursor-pointer py-1"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Customers</span>
        </button>
      </div>

      {/* Header Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-12 h-12 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0">
              {getInitials(account.name)}
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                {account.name}
              </h1>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {[account.city, account.phone].filter(Boolean).join(' · ') || 'No contact details'}
              </p>
            </div>
          </div>

          <div className="text-right shrink-0">
            {!tradeFullyLoaded ? (
              <div className="py-1 flex justify-end">
                <Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Loading" />
              </div>
            ) : hasBalanceDue ? (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-rose-600">
                  Balance due
                </div>
                <div className="text-base sm:text-lg font-black text-rose-600 font-mono tabular-nums">
                  {formatINR(account.balanceDue, false)}
                </div>
              </div>
            ) : hasAdvanceCredit ? (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                  Advance
                </div>
                <div className="text-base sm:text-lg font-black text-emerald-700 font-mono tabular-nums">
                  {formatINR(-account.balanceDue, false)}
                </div>
              </div>
            ) : (
              <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                Settled
              </span>
            )}
          </div>
        </div>

        {/* Action Buttons: small actions row, then main actions row */}
        <div className="pt-3 border-t border-slate-100 space-y-2">
          {(hasPhone || canEditCustomer || (tradeFullyLoaded && hasBalanceDue)) && (
            <div className="flex items-center gap-2">
              {hasPhone && (
                <a
                  href={`tel:${account.phone.replace(/\s+/g, '')}`}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition active:scale-95 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  <Phone className="w-3.5 h-3.5 text-slate-600" />
                  <span>Call</span>
                </a>
              )}

              {canEditCustomer && (
                <button
                  type="button"
                  onClick={() => setEditCustomerOpen(true)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition active:scale-95 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-slate-600" />
                  <span>Edit</span>
                </button>
              )}

              {tradeFullyLoaded && hasBalanceDue && (
                <a
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition active:scale-95 bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Remind</span>
                </a>
              )}
            </div>
          )}

          {(canRecordPayments || canCreateSales) && (
            <div className="flex items-center gap-2">
              {canRecordPayments && (
                <button
                  type="button"
                  onClick={onReceivePayment}
                  className="inline-flex flex-1 min-w-0 items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer active:scale-95"
                >
                  <Wallet className="w-3.5 h-3.5 hidden sm:inline-block shrink-0" />
                  <span>₹ Receive payment</span>
                </button>
              )}

              {canCreateSales && (
                <button
                  type="button"
                  onClick={() => onNewSaleForCustomer(account.party)}
                  className="inline-flex flex-1 min-w-0 items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap bg-purple-600 hover:bg-purple-700 text-white transition cursor-pointer active:scale-95"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Sale</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* 3 Small Stats */}
        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 text-center">
          <div className="bg-slate-50 rounded-xl px-2 py-2 border border-slate-100">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Total bought
            </div>
            <div className="text-xs sm:text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5 truncate flex justify-center">
              {tradeFullyLoaded ? (
                formatINR(account.totalBought, false)
              ) : (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
              )}
            </div>
          </div>
          <div className="bg-slate-50 rounded-xl px-2 py-2 border border-slate-100">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Paid
            </div>
            <div className="text-xs sm:text-sm font-bold text-emerald-700 font-mono tabular-nums mt-0.5 truncate flex justify-center">
              {tradeFullyLoaded ? (
                formatINR(account.totalPaid, false)
              ) : (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
              )}
            </div>
          </div>
          <div className="bg-slate-50 rounded-xl px-2 py-2 border border-slate-100">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Bills
            </div>
            <div className="text-xs sm:text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5 flex justify-center">
              {tradeFullyLoaded ? (
                account.billsCount
              ) : (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Customer app: this customer sees their own bills in the separate customer app */}
      <CustomerAppCard account={account} />

      {/* Khata Table (newest first) */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <table className="w-full table-fixed text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <th className="py-2.5 pl-2 sm:pl-3 pr-1 w-[16%]">Date</th>
              <th className="py-2.5 px-1">Detail</th>
              <th className="py-2.5 px-0.5 text-right w-[17%]">Bill</th>
              <th className="py-2.5 px-0.5 text-right w-[17%]">Paid</th>
              <th
                className={`py-2.5 pl-1 ${
                  canManagePayments ? 'pr-1 w-[18%]' : 'pr-3 w-[20%]'
                } text-right`}
              >
                Bal
              </th>
              {canManagePayments && <th className="py-2.5 pr-1.5 w-[26px]" aria-label="Actions" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[11px] sm:text-xs">
            {!tradeFullyLoaded ? (
              <tr>
                <td colSpan={canManagePayments ? 6 : 5} className="py-8 text-center">
                  <Loader2 className="w-5 h-5 animate-spin text-slate-400 mx-auto" aria-label="Loading" />
                </td>
              </tr>
            ) : account.khataRows.length === 0 ? (
              <tr>
                <td colSpan={canManagePayments ? 6 : 5} className="py-8 text-center text-slate-400 text-xs">
                  No active transactions for this customer.
                </td>
              </tr>
            ) : (
              account.khataRows.map((row) => {
                const isBillClickable = row.kind === 'bill' && Boolean(row.sale);
                const groupParts = groupFromRow(row);
                const isPaymentEntry =
                  Boolean(groupParts) ||
                  (row.kind === 'payment' && Boolean(row.sale) && Boolean(row.paymentEntry)) ||
                  (row.kind === 'advance' && Boolean(row.advance));

                const checkGroupLock = () => {
                  if (!groupParts) return null;
                  const checks = [
                    ...groupParts.salePayments.map((gp) =>
                      canChangeEntry(
                        {
                          createdByUid: gp.payment.recordedBy || gp.sale.createdBy,
                          createdByName: gp.payment.recordedByName || gp.sale.createdByName,
                          createdAt: gp.payment.recordedAt || gp.payment.date || gp.sale.createdAt,
                        },
                        realUserUid,
                        permissions,
                        role
                      )
                    ),
                    ...(groupParts.advance
                      ? [
                          canChangeEntry(
                            {
                              createdByUid: groupParts.advance.createdBy,
                              createdByName: groupParts.advance.createdByName,
                              createdAt: groupParts.advance.createdAt || groupParts.advance.date,
                            },
                            realUserUid,
                            permissions,
                            role
                          ),
                        ]
                      : []),
                  ];
                  return checks.find((c) => !c.allowed) || checks[0] || null;
                };

                const changeCheck =
                  canManagePayments && isPaymentEntry
                    ? groupParts
                      ? checkGroupLock()
                      : row.kind === 'payment' && row.sale && row.paymentEntry
                      ? canChangeEntry(
                          {
                            createdByUid: row.paymentEntry.recordedBy || row.sale.createdBy,
                            createdByName: row.paymentEntry.recordedByName || row.sale.createdByName,
                            createdAt:
                              row.paymentEntry.recordedAt ||
                              row.paymentEntry.date ||
                              row.sale.createdAt,
                          },
                          realUserUid,
                          permissions,
                          role
                        )
                      : row.advance
                      ? canChangeEntry(
                          {
                            createdByUid: row.advance.createdBy,
                            createdByName: row.advance.createdByName,
                            createdAt: row.advance.createdAt || row.advance.date,
                          },
                          realUserUid,
                          permissions,
                          role
                        )
                      : null
                    : null;

                const isEditableRow = Boolean(canManagePayments && isPaymentEntry && changeCheck?.allowed);

                return (
                  <tr
                    key={row.id}
                    onClick={() => {
                      if (isBillClickable && row.sale) onOpenInvoice(row.sale.id);
                    }}
                    className={
                      isBillClickable
                        ? 'hover:bg-indigo-50/50 active:bg-indigo-50 cursor-pointer transition'
                        : ''
                    }
                  >
                    <td className="py-2.5 pl-2 sm:pl-3 pr-1 align-top text-[10px] sm:text-xs text-slate-500 whitespace-nowrap">
                      {row.isOpening ? 'Start' : fmtDDMMYY(row.date)}
                    </td>
                    <td className="py-2.5 px-1 align-top min-w-0">
                      <div
                        className={`font-semibold leading-snug break-words line-clamp-2 ${
                          row.kind === 'advance' || row.kind === 'advance_use'
                            ? 'text-emerald-800'
                            : isBillClickable
                            ? 'text-slate-900'
                            : 'text-slate-700'
                        }`}
                      >
                        {billRef(row.detail)}
                      </div>
                      {row.subDetail && (
                        <div className="text-[10px] text-slate-400 leading-tight mt-0.5 truncate">
                          {billRef(row.subDetail)}
                        </div>
                      )}
                      {changeCheck && !changeCheck.allowed && (
                        <div className="text-[10px] text-slate-400 leading-tight mt-0.5 break-words">
                          {formatLockReason(changeCheck.reason)}
                        </div>
                      )}
                      {changeCheck &&
                        changeCheck.allowed &&
                        role !== 'admin' &&
                        changeCheck.timeLeftLabel && (
                          <div className="text-[10px] text-slate-400 leading-tight mt-0.5">
                            Can change for {changeCheck.timeLeftLabel} more
                          </div>
                        )}
                    </td>
                    <td className="py-2.5 px-0.5 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs text-rose-600 font-semibold whitespace-nowrap">
                      {row.billAmount !== null && row.billAmount > 0
                        ? fmtTableMoney(row.billAmount)
                        : '—'}
                    </td>
                    <td className="py-2.5 px-0.5 text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-semibold whitespace-nowrap">
                      {row.paidAmount !== null && row.paidAmount > 0 ? (
                        <span className="text-emerald-600">{fmtTableMoney(row.paidAmount)}</span>
                      ) : row.kind === 'advance_use' && row.infoAmount ? (
                        <span
                          className="text-[10px] font-medium text-emerald-700/75"
                          title="Adjusted from advance"
                        >
                          ({fmtTableMoney(row.infoAmount)})
                        </span>
                      ) : (
                        <span className="text-emerald-600">—</span>
                      )}
                    </td>
                    <td
                      className={`py-2.5 pl-1 ${
                        canManagePayments ? 'pr-1' : 'pr-3'
                      } text-right align-top font-mono tabular-nums text-[10px] sm:text-xs font-bold whitespace-nowrap ${
                        row.balanceAfter < -0.009 ? 'text-emerald-700' : 'text-slate-900'
                      }`}
                    >
                      {row.isOpening && Math.abs(row.balanceAfter) > 0.009 ? (
                        <>
                          {fmtTableMoney(Math.abs(row.balanceAfter))}
                          <span className="ml-1 text-[9px] font-semibold uppercase tracking-wide">{row.balanceAfter < 0 ? 'Cr' : 'Db'}</span>
                        </>
                      ) : row.balanceAfter < -0.009 ? (
                        <>
                          <span className="block text-[9px] font-semibold uppercase tracking-wide leading-none mb-0.5">Adv</span>
                          {fmtTableMoney(-row.balanceAfter)}
                        </>
                      ) : (
                        fmtTableMoney(row.balanceAfter)
                      )}
                    </td>
                    {canManagePayments && (
                      <td className="py-1.5 pr-1 align-top text-right">
                        {isEditableRow ? (
                          <button
                            type="button"
                            onClick={(e) => openMenuForRow(e, row)}
                            aria-label="Payment actions"
                            className="w-6 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 active:bg-slate-200 transition cursor-pointer"
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Bottom Link: Share statement */}
      <div className="flex justify-center pt-1">
        <button
          type="button"
          onClick={handleShareStatement}
          disabled={sharingPdf || account.khataRows.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition cursor-pointer active:scale-95 disabled:opacity-50"
        >
          <FileText className="w-4 h-4" />
          <span>{sharingPdf ? 'Creating PDF…' : 'Share statement'}</span>
        </button>
      </div>

      {/* Floating ⋮ Action Popover */}
      {menuState && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setMenuState(null)}
            aria-hidden="true"
          />
          <div
            style={{ top: menuState.top, right: menuState.right }}
            className="fixed z-50 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1 overflow-hidden"
          >
            {canEditPayments && (menuState.target || menuState.group) && (
              <button
                type="button"
                onClick={() => {
                  const t = menuState.target;
                  const g = menuState.group;
                  setMenuState(null);
                  if (g) setEditingGroup(g);
                  else if (t) setEditingTarget(t);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center gap-2 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 text-indigo-600" />
                <span>Edit</span>
              </button>
            )}
            {canDeletePayments && (
              <button
                type="button"
                onClick={() => {
                  const t = menuState.target;
                  const g = menuState.group;
                  setMenuState(null);
                  if (g) setRemovingGroup(g);
                  else if (t) setRemovingTarget(t);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 active:bg-rose-100 flex items-center gap-2 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* Edit Customer Details Sheet */}
      {editCustomerOpen && (
        <EditCustomerSheet
          account={account}
          otherCustomerNames={otherCustomerNames}
          otherCustomerPhones={otherCustomerPhones}
          onClose={() => setEditCustomerOpen(false)}
          onSave={async (details, openingDue) => {
            await updateCustomerDetails(
              account.sales.map((s) => s.id),
              account.advances.map((a) => a.id),
              details,
              account.savedCustomerId,
              openingDue
            );
            showActionToast('Customer updated', details.name.trim(), 'success');
            onCustomerKeyChange?.(getCustomerKey(details));
          }}
        />
      )}

      {/* Edit one payment that covered several bills and/or an advance */}
      {editingGroup && (() => {
        const linkedCash = findCashEntryForGroup(editingGroup.salePayments, editingGroup.advance);
        const gids = [
          ...editingGroup.salePayments.map((x) => x.payment.groupId),
          editingGroup.advance?.groupId,
        ].filter(Boolean) as string[];
        const existingGid = gids.length > 0 && gids.every((x) => x === gids[0]) ? gids[0] : undefined;
        return (
          <EditPaymentGroupSheet
            group={editingGroup}
            customerName={account.name}
            salesReturns={salesReturns}
            cashAccounts={cashAccounts}
            linkedCashEntry={linkedCash}
            onClose={() => setEditingGroup(null)}
            onSave={async (input) => {
              const candidateSaleIds = account.sales
                .filter((s) => s.status !== 'cancelled')
                .map((s) => s.id);
              const res = await editCustomerPaymentGroup({
                oldSalePayments: editingGroup.salePayments.map((x) => ({
                  saleId: x.sale.id,
                  paymentId: x.payment.id,
                })),
                oldAdvanceId: editingGroup.advance?.id,
                customer: {
                  key: account.key,
                  name: account.name,
                  phone: account.phone || undefined,
                },
                candidateSaleIds,
                amount: input.amount,
                date: input.date,
                mode: input.mode,
                note: input.note,
                groupId: existingGid,
              });
              await syncCashBank(res.groupId || existingGid, {
                date: input.date,
                amountDelta: round2(res.nextTotal - res.oldTotal),
                accountId: input.accountId,
                entryId: linkedCash?.id,
              });
              showActionToast('Payment updated', account.name, 'success');
            }}
          />
        );
      })()}

      {/* Remove one payment that covered several bills and/or an advance */}
      {removingGroup && (() => {
        const linkedCash = findCashEntryForGroup(removingGroup.salePayments, removingGroup.advance);
        return (
          <RemovePaymentGroupSheet
            group={removingGroup}
            currentPartyDue={account.balanceDue}
            onClose={() => setRemovingGroup(null)}
            onConfirm={async () => {
              for (const part of removingGroup.salePayments) {
                await deleteSalePayment(part.sale.id, part.payment.id);
              }
              if (removingGroup.advance) {
                await deleteCustomerAdvance(removingGroup.advance.id);
              }
              const totalAmt = round2(
                removingGroup.salePayments.reduce((a, x) => a + (x.payment.amount || 0), 0) +
                  (removingGroup.advance?.amount || 0)
              );
              const gids = [
                ...removingGroup.salePayments.map((x) => x.payment.groupId),
                removingGroup.advance?.groupId,
              ].filter(Boolean) as string[];
              const gid = gids.length > 0 && gids.every((x) => x === gids[0]) ? gids[0] : undefined;
              await syncCashBank(gid, {
                amountDelta: -totalAmt,
                entryId: linkedCash?.id,
              });
              const summaryLabel =
                [
                  removingGroup.salePayments.map((p) => p.sale.invoiceNumber).join(', '),
                  removingGroup.advance ? 'Advance' : '',
                ]
                  .filter(Boolean)
                  .join(' + ') || account.name;
              showActionToast('Payment removed', summaryLabel, 'success');
            }}
          />
        );
      })()}

      {/* Edit Payment / Advance Sheet */}
      {editingTarget && (() => {
        const linkedCash =
          editingTarget.kind === 'sale_payment'
            ? findCashEntryForGroup([{ sale: editingTarget.sale, payment: editingTarget.payment }])
            : findCashEntryForGroup([], editingTarget.advance);
        const canMultiAllocate =
          editingTarget.kind === 'sale_payment' &&
          (Boolean(editingTarget.payment.groupId) || Boolean(linkedCash));
        return (
          <EditPaymentEntrySheet
            target={editingTarget}
            salesReturns={salesReturns}
            cashAccounts={cashAccounts}
            linkedCashEntry={linkedCash}
            canMultiAllocate={canMultiAllocate}
            onClose={() => setEditingTarget(null)}
            onSave={async (input) => {
              if (editingTarget.kind === 'sale_payment' && canMultiAllocate) {
                const candidateSaleIds = account.sales
                  .filter((s) => s.status !== 'cancelled')
                  .map((s) => s.id);
                const res = await editCustomerPaymentGroup({
                  oldSalePayments: [{ saleId: editingTarget.sale.id, paymentId: editingTarget.payment.id }],
                  customer: {
                    key: account.key,
                    name: account.name,
                    phone: account.phone || undefined,
                  },
                  candidateSaleIds,
                  amount: input.amount,
                  date: input.date,
                  mode: input.mode,
                  note: input.note,
                  groupId: editingTarget.payment.groupId,
                });
                await syncCashBank(res.groupId || editingTarget.payment.groupId, {
                  date: input.date,
                  amountDelta: round2(res.nextTotal - res.oldTotal),
                  accountId: input.accountId,
                  entryId: linkedCash?.id,
                });
                showActionToast('Payment updated', account.name, 'success');
              } else if (editingTarget.kind === 'sale_payment') {
                await editSalePayment(editingTarget.sale.id, editingTarget.payment.id, input);
                await syncCashBank(editingTarget.payment.groupId, {
                  date: input.date,
                  amountDelta: round2(input.amount - editingTarget.payment.amount),
                  accountId: input.accountId,
                  entryId: linkedCash?.id,
                });
                showActionToast('Payment updated', `${editingTarget.sale.invoiceNumber}`, 'success');
              } else {
                await editCustomerAdvance(editingTarget.advance.id, input);
                await syncCashBank(editingTarget.advance.groupId, {
                  date: input.date,
                  amountDelta: round2(input.amount - editingTarget.advance.amount),
                  accountId: input.accountId,
                  entryId: linkedCash?.id,
                });
                showActionToast('Advance updated', `${account.name}`, 'success');
              }
            }}
          />
        );
      })()}

      {/* Remove Payment / Advance Confirm Sheet */}
      {removingTarget && (() => {
        const linkedCash =
          removingTarget.kind === 'sale_payment'
            ? findCashEntryForGroup([{ sale: removingTarget.sale, payment: removingTarget.payment }])
            : findCashEntryForGroup([], removingTarget.advance);
        return (
          <RemovePaymentConfirmSheet
            target={removingTarget}
            currentPartyDue={account.balanceDue}
            onClose={() => setRemovingTarget(null)}
            onConfirm={async () => {
              if (removingTarget.kind === 'sale_payment') {
                await deleteSalePayment(removingTarget.sale.id, removingTarget.payment.id);
                await syncCashBank(removingTarget.payment.groupId, {
                  amountDelta: -round2(removingTarget.payment.amount),
                  entryId: linkedCash?.id,
                });
                showActionToast('Payment removed', `${removingTarget.sale.invoiceNumber}`, 'success');
              } else {
                await deleteCustomerAdvance(removingTarget.advance.id);
                await syncCashBank(removingTarget.advance.groupId, {
                  amountDelta: -round2(removingTarget.advance.amount),
                  entryId: linkedCash?.id,
                });
                showActionToast('Advance removed', `${account.name}`, 'success');
              }
            }}
          />
        );
      })()}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Edit Payment / Advance Bottom Sheet
// ---------------------------------------------------------------------------
const EditCustomerSheet: React.FC<{
  account: CustomerAccount;
  otherCustomerNames: string[];
  otherCustomerPhones: { name: string; phone: string }[];
  onClose: () => void;
  onSave: (details: PartyInfo, openingDue?: number) => Promise<void>;
}> = ({ account, otherCustomerNames, otherCustomerPhones, onClose, onSave }) => {
  const [obType, setObType] = useState<'cr' | 'db'>(account.openingDue > 0 ? 'db' : 'cr');
  const [oldDue, setOldDue] = useState(account.openingDue ? String(Math.abs(account.openingDue)) : '');
  const [name, setName] = useState(account.name || '');
  const [phone, setPhone] = useState(account.phone || '');
  const [address, setAddress] = useState(account.address || '');
  const [gstin, setGstin] = useState(account.gstin || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clash = otherCustomerNames.find((n) => customerNameKey(n) === customerNameKey(name) && customerNameKey(name) !== '') || '';

  const phoneOwner =
    (customerPhoneKey(phone) &&
      otherCustomerPhones.find((p) => customerPhoneKey(p.phone) === customerPhoneKey(phone))?.name) ||
    '';

  const submit = async () => {
    if (!name.trim()) {
      setError('Customer name is required.');
      return;
    }
    if (clash) {
      setError(`A customer named "${clash}" already exists.`);
      return;
    }
    if (phoneOwner) {
      setError(`This phone number belongs to "${phoneOwner}".`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const amt = Math.max(0, Number(oldDue) || 0);
      const due = obType === 'db' ? amt : -amt;
      await onSave({ name: name.trim(), phone: phone.trim(), address: address.trim(), gstin: gstin.trim() }, due);
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not update customer.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={Pencil}
      title="Edit customer"
      subtitle={account.name}
      footer={
        <PrimaryButton tone="indigo" busy={busy} onClick={submit}>
          Save
        </PrimaryButton>
      }
    >
      <Field label="Name *">
        <input className={inputCls} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="Customer name" />
      </Field>
      {clash && (
        <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          "{clash}" already exists. Use a different name.
        </div>
      )}
      <Field label="Phone">
        <input className={inputCls} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" />
      </Field>
      {phoneOwner && (
        <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          This phone number belongs to "{phoneOwner}".
        </div>
      )}
      <Field label="Address">
        <input className={inputCls} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Address, city" />
      </Field>
      <Field label="GSTIN">
        <input className={inputCls} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="Optional" />
      </Field>
      <OpeningBalanceField type={obType} amount={oldDue} onType={setObType} onAmount={setOldDue} />
      <ErrorBox message={error} />
    </Sheet>
  );
};

function pickAccountForMode(
  nextMode: PaymentMode,
  currentAccountId: string,
  cashAccounts: CashAccount[]
): string {
  if (cashAccounts.length === 0) return currentAccountId;
  const wantCash = nextMode === 'cash';
  const matching = cashAccounts.filter((a) => (wantCash ? a.type === 'cash' : a.type !== 'cash'));
  if (matching.length === 0) return currentAccountId;
  if (matching.length === 1 || !matching.some((a) => a.id === currentAccountId)) {
    return matching[0].id;
  }
  return currentAccountId;
}

const EditPaymentEntrySheet: React.FC<{
  target: PaymentTarget;
  salesReturns: SalesReturn[];
  cashAccounts: CashAccount[];
  linkedCashEntry: CashEntry | null;
  canMultiAllocate: boolean;
  onClose: () => void;
  onSave: (p: {
    amount: number;
    mode: PaymentMode;
    date: string;
    note: string;
    accountId?: string;
  }) => Promise<void>;
}> = ({
  target,
  salesReturns,
  cashAccounts,
  linkedCashEntry,
  canMultiAllocate,
  onClose,
  onSave,
}) => {
  const [amount, setAmount] = useState(String(target.amount));
  const [mode, setMode] = useState<PaymentMode>(
    EDIT_PAYMENT_MODES.some((m) => m.id === target.mode) ? target.mode : 'cash'
  );
  const [accountId, setAccountId] = useState(linkedCashEntry?.accountId || '');
  const [date, setDate] = useState(target.date || todayISODate());
  const [note, setNote] = useState(target.note || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSalePay = target.kind === 'sale_payment';
  const editCheck = isSalePay
    ? checkCustomerGroupAmountEditable({
        salePayments: [{ sale: target.sale, payment: target.payment }],
        advances: [],
        salesReturns,
      })
    : { editable: true };
  const canEditAmount = isSalePay ? editCheck.editable : true;

  const maxForInvoice =
    isSalePay && !canMultiAllocate
      ? Math.max(0, round2(moneyPosition(target.sale).balance + target.payment.amount))
      : Infinity;
  const usedAdvance =
    target.kind === 'advance'
      ? round2((target.advance.uses || []).reduce((a, u) => a + (u.amount || 0), 0))
      : 0;
  const usedInvoicesLabel =
    target.kind === 'advance'
      ? Array.from(new Set((target.advance.uses || []).map((u) => u.invoiceNumber))).join(', ')
      : '';

  const showAccountSelect = Boolean(linkedCashEntry && cashAccounts.length > 0);

  const handleModeSelect = (nextMode: PaymentMode) => {
    setMode(nextMode);
    if (showAccountSelect) {
      setAccountId((prev) => pickAccountForMode(nextMode, prev, cashAccounts));
    }
  };

  const submit = async () => {
    setError(null);
    const num = canEditAmount ? round2(Number(amount)) : target.amount;
    if (canEditAmount) {
      if (!(num > 0)) {
        setError('Enter an amount more than 0.');
        return;
      }
      if (isSalePay && !canMultiAllocate && num > maxForInvoice + 0.009) {
        setError(`Max ${fmtCompactMoney(maxForInvoice)} for ${target.sale.invoiceNumber}`);
        return;
      }
      if (target.kind === 'advance' && num < usedAdvance - 0.009) {
        setError(
          `${fmtCompactMoney(usedAdvance)} already used on ${usedInvoicesLabel || 'invoices'}`
        );
        return;
      }
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('No internet connection — nothing was saved. Please try again.');
      return;
    }
    setBusy(true);
    try {
      await onSave({
        amount: num,
        mode,
        date: date || todayISODate(),
        note,
        accountId: showAccountSelect ? accountId : undefined,
      });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not update payment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="emerald"
      icon={CheckCircle2}
      title={isSalePay ? 'Edit payment' : 'Edit advance payment'}
      subtitle={
        isSalePay
          ? canMultiAllocate
            ? [`Payment ${fmtCompactMoney(target.amount)}`, target.sale.customer.name]
                .filter(Boolean)
                .join(' · ')
            : `${target.sale.invoiceNumber} · ${target.sale.customer.name}`
          : target.advance.partyName
      }
      footer={
        <PrimaryButton tone="emerald" busy={busy} onClick={submit}>
          Save changes
        </PrimaryButton>
      }
    >
      {isSalePay && !canMultiAllocate ? (
        <InfoBox>
          Max for {target.sale.invoiceNumber}:{' '}
          <b>{formatINR(maxForInvoice, maxForInvoice % 1 !== 0)}</b>
        </InfoBox>
      ) : target.kind === 'advance' && usedAdvance > 0.009 ? (
        <InfoBox>
          Minimum <b>{formatINR(usedAdvance, usedAdvance % 1 !== 0)}</b> (already used on{' '}
          <b>{usedInvoicesLabel || 'invoices'}</b>)
        </InfoBox>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount (₹) *">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            disabled={!canEditAmount}
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
            className={`${inputCls} disabled:bg-slate-100 disabled:text-slate-500`}
            autoFocus={canEditAmount}
          />
        </Field>
        <Field label="Date">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputCls}
          />
        </Field>
      </div>
      {!canEditAmount && editCheck.reason && (
        <p className="text-[11px] text-slate-500 -mt-1">{editCheck.reason}</p>
      )}

      <Field label="Paid by">
        <div className="grid grid-cols-4 gap-1.5">
          {EDIT_PAYMENT_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => handleModeSelect(m.id)}
              className={`py-2 rounded-lg text-xs font-bold border cursor-pointer transition ${
                mode === m.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </Field>

      {showAccountSelect && (
        <Field label="Account">
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className={inputCls}
          >
            {cashAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field label="Note">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="UTR / cheque no. / note (optional)"
          className={inputCls}
        />
      </Field>

      <ErrorBox message={error} />
    </Sheet>
  );
};

const EditPaymentGroupSheet: React.FC<{
  group: PaymentGroupPayload;
  customerName: string;
  salesReturns: SalesReturn[];
  cashAccounts: CashAccount[];
  linkedCashEntry: CashEntry | null;
  onClose: () => void;
  onSave: (p: {
    amount: number;
    mode: PaymentMode;
    date: string;
    note: string;
    accountId?: string;
  }) => Promise<void>;
}> = ({
  group,
  customerName,
  salesReturns,
  cashAccounts,
  linkedCashEntry,
  onClose,
  onSave,
}) => {
  const editCheck = checkCustomerGroupAmountEditable({
    salePayments: group.salePayments,
    advances: group.advance ? [group.advance] : [],
    salesReturns,
  });
  const canEditAmount = editCheck.editable;

  const totalAmt = round2(
    group.salePayments.reduce((a, p) => a + (p.payment.amount || 0), 0) + (group.advance?.amount || 0)
  );
  const firstMode = group.salePayments[0]?.payment.mode || group.advance?.mode || 'cash';
  const firstDate = (
    group.salePayments[0]?.payment.date ||
    group.advance?.date ||
    todayISODate()
  ).slice(0, 10);
  const firstNote = group.salePayments[0]?.payment.note || group.advance?.note || '';

  const [amount, setAmount] = useState(String(totalAmt));
  const [mode, setMode] = useState<PaymentMode>(
    EDIT_PAYMENT_MODES.some((m) => m.id === firstMode) ? firstMode : 'cash'
  );
  const [accountId, setAccountId] = useState(linkedCashEntry?.accountId || '');
  const [date, setDate] = useState(firstDate || todayISODate());
  const [note, setNote] = useState(firstNote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const showAccountSelect = Boolean(linkedCashEntry && cashAccounts.length > 0);

  const handleModeSelect = (nextMode: PaymentMode) => {
    setMode(nextMode);
    if (showAccountSelect) {
      setAccountId((prev) => pickAccountForMode(nextMode, prev, cashAccounts));
    }
  };

  const submit = async () => {
    setError(null);
    const num = canEditAmount ? round2(Number(amount)) : totalAmt;
    if (canEditAmount && !(num > 0)) {
      setError('Enter an amount more than 0.');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('No internet connection — nothing was saved. Please try again.');
      return;
    }
    setBusy(true);
    try {
      await onSave({
        amount: num,
        mode,
        date: date || todayISODate(),
        note,
        accountId: showAccountSelect ? accountId : undefined,
      });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not update payment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="emerald"
      icon={CheckCircle2}
      title="Edit payment"
      subtitle={[`Payment ${fmtCompactMoney(totalAmt)}`, customerName].filter(Boolean).join(' · ')}
      footer={
        <PrimaryButton tone="emerald" busy={busy} onClick={submit}>
          Save changes
        </PrimaryButton>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount (₹) *">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            disabled={!canEditAmount}
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
            className={`${inputCls} disabled:bg-slate-100 disabled:text-slate-500`}
          />
        </Field>
        <Field label="Date">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputCls}
          />
        </Field>
      </div>
      {!canEditAmount && editCheck.reason && (
        <p className="text-[11px] text-slate-500 -mt-1">{editCheck.reason}</p>
      )}

      <Field label="Paid by">
        <div className="grid grid-cols-4 gap-1.5">
          {EDIT_PAYMENT_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => handleModeSelect(m.id)}
              className={`py-2 rounded-lg text-xs font-bold border cursor-pointer transition ${
                mode === m.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </Field>

      {showAccountSelect && (
        <Field label="Account">
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className={inputCls}
          >
            {cashAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field label="Note">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="UTR / cheque no. / note (optional)"
          className={inputCls}
        />
      </Field>

      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Remove Payment / Advance Confirm Sheet
// ---------------------------------------------------------------------------
const RemovePaymentGroupSheet: React.FC<{
  group: PaymentGroupPayload;
  currentPartyDue: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}> = ({ group, currentPartyDue, onClose, onConfirm }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amt = round2(
    group.salePayments.reduce((a, p) => a + (p.payment.amount || 0), 0) +
      (group.advance?.amount || 0)
  );
  const nextDue = round2(currentPartyDue + amt);
  const payDate = group.salePayments[0]?.payment.date || group.advance?.date || '';
  const coveredLabel = [
    group.salePayments.map((p) => p.sale.invoiceNumber).filter(Boolean).join(', '),
    group.advance ? `${fmtCompactMoney(group.advance.amount)} advance` : '',
  ]
    .filter(Boolean)
    .join(' + ');
  const isAdvanceUsed = Boolean(group.advance && (group.advance.uses || []).length > 0);

  const submit = async () => {
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('No internet connection — nothing was saved. Please try again.');
      return;
    }
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not remove payment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="rose"
      icon={Trash2}
      title="Remove payment?"
      subtitle={coveredLabel}
      footer={
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="py-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            Go Back
          </button>
          <PrimaryButton tone="rose" busy={busy} onClick={submit}>
            Remove
          </PrimaryButton>
        </div>
      }
    >
      <p className="text-sm text-slate-700 leading-relaxed">
        Remove payment of <b>{fmtCompactMoney(amt)}</b> on <b>{fmtDate(payDate)}</b>? It covered{' '}
        <b>{coveredLabel}</b>. Party due goes from{' '}
        <b>{fmtPartyBalanceText(currentPartyDue)}</b> to <b>{fmtPartyBalanceText(nextDue)}</b>.
      </p>
      {isAdvanceUsed && group.advance && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
          Part of the advance was applied to bills ({group.advance.uses.map((u) => u.invoiceNumber).join(', ')}). Removing it will also remove those advance adjustments.
        </div>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

const RemovePaymentConfirmSheet: React.FC<{
  target: PaymentTarget;
  currentPartyDue: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}> = ({ target, currentPartyDue, onClose, onConfirm }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amt = target.amount;
  const nextDue = round2(currentPartyDue + amt);
  const isAdvanceUsed =
    target.kind === 'advance' && (target.advance.uses || []).length > 0;

  const submit = async () => {
    setError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('No internet connection — nothing was saved. Please try again.');
      return;
    }
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not remove payment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="rose"
      icon={Trash2}
      title="Remove payment?"
      subtitle={
        target.kind === 'sale_payment'
          ? `${target.sale.invoiceNumber} · ${target.sale.customer.name}`
          : target.advance.partyName
      }
      footer={
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="py-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            Go Back
          </button>
          <PrimaryButton tone="rose" busy={busy} onClick={submit}>
            Remove
          </PrimaryButton>
        </div>
      }
    >
      <p className="text-sm text-slate-700 leading-relaxed">
        Remove payment of <b>{fmtCompactMoney(amt)}</b> on <b>{fmtDate(target.date)}</b>? Party due
        goes from <b>{fmtPartyBalanceText(currentPartyDue)}</b> to{' '}
        <b>{fmtPartyBalanceText(nextDue)}</b>.
      </p>

      {isAdvanceUsed && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
          Part of this advance was applied to bills ({target.advance.uses.map((u) => u.invoiceNumber).join(', ')}). Removing it will also remove those advance adjustments.
        </div>
      )}

      <ErrorBox message={error} />
    </Sheet>
  );
};
