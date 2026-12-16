import React, { useMemo, useState } from 'react';
import {
  ChevronRight,
  Eye,
  MoreVertical,
  Pencil,
  Search,
  Trash2,
  Undo2,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useInventory } from '../../context/InventoryContext';
import { PurchaseLineInput, useTrade } from '../../context/TradeContext';
import { mirrorPaymentsToCashBank, syncCashEntryFromPayment } from '../../hooks/useCashBank';
import { useUnifiedParties } from '../../hooks/useUnifiedParties';
import { PartyInfo, PaymentEntry, PaymentMode, Purchase, PurchaseReturn } from '../../types/inventory';
import { getItemQuantity } from '../../utils/itemResolver';
import {
  calcLine,
  formatINR,
  moneyPosition,
  newId,
  round2,
  sumLines,
  todayISODate,
} from '../../utils/tradeMath';
import { purchaseReturnPdf } from '../../utils/tradeDocuments';
import { CashAccountSelect } from '../cashbank/CashAccountSelect';
import {
  canCreatePartyRole,
  canLinkRolePair,
  findCrossRoleNameConflict,
  findMatchingUnifiedParty,
  personNameKey,
  personPhoneKey,
  searchAndOrderUnifiedParties,
  toPartyLinkMember,
  UnifiedParty,
} from './partyDirectory';
import { SupplierSummary } from './supplierKhata';
import { UnifiedPartyOptionRow } from './UnifiedPartyOptionRow';
import { NameConflictBox } from './LinkAccountSheet';
import {
  Chip,
  ConfirmDialog,
  ErrorBox,
  Field,
  InfoBox,
  OpeningBalanceField,
  PdfButtons,
  PrimaryButton,
  Sheet,
  SmallButton,
  Tone,
  Totals,
  fmtDate,
  fmtDateTime,
  inputCls,
} from './TradeUI';

export const PO_STATUS: Record<Purchase['status'], { label: string; tone: Tone }> = {
  ordered: { label: 'Ordered', tone: 'indigo' },
  partly_received: { label: 'Partly received', tone: 'sky' },
  received: { label: 'Received', tone: 'emerald' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
};

export const PO_PAY_STATUS: Record<string, { label: string; tone: Tone }> = {
  unpaid: { label: 'Unpaid', tone: 'rose' },
  partly_paid: { label: 'Partly paid', tone: 'amber' },
  paid: { label: 'Paid', tone: 'emerald' },
  refund_due: { label: 'Refund due', tone: 'amber' },
};

export const poToLocalDayKey = (iso?: string): string => {
  if (!iso) return todayISODate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return todayISODate();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const isPoLate = (p: Purchase, todayKey: string): boolean =>
  (p.status === 'ordered' || p.status === 'partly_received') &&
  Boolean(p.expectedDate) &&
  poToLocalDayKey(p.expectedDate) < todayKey;

export const poBillNo = (p: Purchase): string =>
  ((p.receipts || []).find((r) => r.billNumber && String(r.billNumber).trim())?.billNumber || '')
    .toString()
    .trim();

export const billDateOf = (p: Purchase) =>
  (p.receipts || []).find((r) => r.billDate)?.billDate || p.createdAt;

export const poDayKey = (p: Purchase): string => {
  const bd = (p.receipts || []).find((r) => r.billDate)?.billDate;
  return bd ? poToLocalDayKey(bd) : poToLocalDayKey(p.createdAt);
};

export const PurchaseReturnDetailSheet: React.FC<{
  r: PurchaseReturn;
  po?: Purchase;
  showPrices: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onOpenParentPo: (poId: string) => void;
  onEdit?: (r: PurchaseReturn) => void;
  onDelete?: (r: PurchaseReturn) => void;
  onError: (m: string) => void;
}> = ({ r, po, showPrices, canEdit, canDelete, onClose, onOpenParentPo, onEdit, onDelete, onError }) => (
  <Sheet
    open
    onClose={onClose}
    tone="amber"
    icon={Undo2}
    title={`${r.returnNumber} · Purchase Return`}
    subtitle={`${r.supplierName} · Against ${r.poNumber}`}
  >
    <div className="flex gap-1.5 flex-wrap">
      <Chip tone="amber">Purchase Return</Chip>
      <Chip tone="slate">Against {r.poNumber}</Chip>
    </div>

    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
      {r.lines.map((l) => (
        <div key={l.itemId} className="p-3 text-xs flex justify-between gap-2">
          <div className="min-w-0">
            <div className="font-bold text-slate-800 truncate">{l.itemName}</div>
            <div className="text-slate-500">
              {l.quantity} {l.unit}
              {showPrices ? ` × ${formatINR(l.rate)}` : ''}
            </div>
          </div>
          {showPrices && <div className="font-bold text-slate-900 shrink-0">{formatINR(l.amount)}</div>}
        </div>
      ))}
    </div>

    {showPrices && <Totals rows={[{ label: 'Debit note total', value: formatINR(r.total), bold: true }]} />}

    <div className="text-xs text-slate-500">
      Reason: <b className="text-slate-800">{r.reason}</b> · {fmtDate(r.date || r.createdAt)} · by {r.createdByName || '—'}
    </div>

    <div className="flex flex-wrap gap-2 pt-1">
      {showPrices && (
        <PdfButtons
          build={() => purchaseReturnPdf(r, po)}
          fileName={`${r.returnNumber}.pdf`}
          title={`Debit note ${r.returnNumber}`}
          onError={onError}
        />
      )}
      {po && (
        <SmallButton icon={Eye} onClick={() => onOpenParentPo(po.id)}>
          View {po.poNumber}
        </SmallButton>
      )}
      {canEdit && onEdit && po && (
        <SmallButton tone="indigo" icon={Pencil} onClick={() => onEdit(r)}>
          Edit
        </SmallButton>
      )}
      {canDelete && onDelete && (
        <SmallButton tone="rose" icon={Trash2} onClick={() => onDelete(r)}>
          Delete
        </SmallButton>
      )}
    </div>
  </Sheet>
);

export type PoMenuItem = { label: string; tone: 'indigo' | 'amber' | 'rose' | 'emerald'; onClick: () => void };

const SUPPLIER_PAY_MODES: { id: PaymentMode; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: 'bank', label: 'Bank' },
  { id: 'cheque', label: 'Cheque' },
  { id: 'other', label: 'Other' },
];

export const EditSupplierPaymentSheet: React.FC<{
  po: Purchase;
  payment: PaymentEntry;
  onClose: () => void;
  onSave: (p: { amount: number; date: string; mode: PaymentMode; note: string }) => Promise<void>;
}> = ({ po, payment, onClose, onSave }) => {
  const [amount, setAmount] = useState(String(payment.amount));
  const [date, setDate] = useState(payment.date || todayISODate());
  const [mode, setMode] = useState<PaymentMode>(
    SUPPLIER_PAY_MODES.some((m) => m.id === payment.mode) ? payment.mode : 'other'
  );
  const [note, setNote] = useState(payment.note || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const maxAllowed = Math.max(0, round2(moneyPosition(po).balance + payment.amount));
  const submit = async () => {
    setError(null);
    const n = round2(Number(amount));
    if (!(n > 0)) return setError('Enter an amount more than 0.');
    if (n > maxAllowed + 0.009) return setError(`Amount can't be more than ${formatINR(maxAllowed)}.`);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    setBusy(true);
    try {
      await onSave({ amount: n, date: date || todayISODate(), mode, note });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not update the payment.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      tone="emerald"
      icon={Wallet}
      title="Edit payment"
      subtitle={`${po.poNumber} · ${po.supplier.name}`}
      footer={
        <PrimaryButton tone="emerald" busy={busy} onClick={submit}>
          Save changes
        </PrimaryButton>
      }
    >
      <InfoBox>
        Most you can enter: <b>{formatINR(maxAllowed)}</b>
      </InfoBox>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount (₹) *">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
            className={inputCls}
            autoFocus
          />
        </Field>
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </Field>
      </div>
      <Field label="Mode">
        <select value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)} className={inputCls}>
          {SUPPLIER_PAY_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Note">
        <input type="text" value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
      </Field>
      <ErrorBox message={error} />
    </Sheet>
  );
};

export const PurchaseDetailPage: React.FC<{
  po: Purchase;
  returns: PurchaseReturn[];
  showPrices: boolean;
  supplierDue: number | null;
  pdf: React.ReactNode;
  menuItems: PoMenuItem[];
  onReceive?: () => void;
  onPay?: () => void;
  onRefund?: () => void;
  onClose: () => void;
}> = ({ po, returns, showPrices, supplierDue, pdf, menuItems, onReceive, onPay, onRefund, onClose }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  // Payment actions live in the ⋮ menu, above Edit / Return / Cancel / Delete
  const allMenu: PoMenuItem[] = [
    ...(onPay ? [{ label: '₹ Make payment', tone: 'emerald' as const, onClick: onPay }] : []),
    ...(onRefund ? [{ label: 'Refund received', tone: 'amber' as const, onClick: onRefund }] : []),
    ...menuItems,
  ];
  const { permissions: authPerms } = useAuth();
  const { showActionToast: toastMsg } = useInventory();
  const { editPurchasePayment, deletePurchasePayment } = useTrade();
  const [editPay, setEditPay] = useState<PaymentEntry | null>(null);
  const [delPay, setDelPay] = useState<PaymentEntry | null>(null);
  const canChangePay = !!authPerms.canRecordPurchasePayments && po.status !== 'cancelled';
  const syncCashBank = async (groupId: string | undefined, change: { date?: string; amountDelta?: number }) => {
    if (!groupId || !authPerms.canManageCashBank) return;
    const msg = await syncCashEntryFromPayment('supplier_payment', groupId, change);
    if (msg) toastMsg('Payment changed, but Cash & Bank was not updated', msg, 'error');
  };
  const pos = moneyPosition(po);
  const cancelled = po.status === 'cancelled';
  const billNo = poBillNo(po);
  const late = isPoLate(po, todayISODate());
  const payments = [
    ...(po.payments || []).map((p) => ({ ...p, refund: false })),
    ...(po.refunds || []).map((p) => ({ ...p, refund: true })),
  ];
  const toneCls: Record<PoMenuItem['tone'], string> = {
    indigo: 'text-indigo-700',
    emerald: 'text-emerald-700',
    amber: 'text-amber-700',
    rose: 'text-rose-600',
  };
  const STRIP: Record<string, { box: string; dot: string; text: string }> = {
    rose: { box: 'bg-rose-50 border-rose-200', dot: 'bg-rose-600', text: 'text-rose-800' },
    amber: { box: 'bg-amber-50 border-amber-200', dot: 'bg-amber-500', text: 'text-amber-800' },
    emerald: { box: 'bg-emerald-50 border-emerald-200', dot: 'bg-emerald-600', text: 'text-emerald-800' },
    slate: { box: 'bg-slate-100 border-slate-200', dot: 'bg-slate-400', text: 'text-slate-700' },
  };
  const strip =
    STRIP[cancelled ? 'slate' : pos.status === 'paid' ? 'emerald' : pos.status === 'unpaid' ? 'rose' : 'amber'];
  const stripRight = cancelled
    ? ''
    : pos.balance > 0.009
    ? `${formatINR(pos.balance)} due`
    : pos.balance < -0.009
    ? `${formatINR(-pos.balance)} refund due`
    : `${formatINR(pos.netPaid)} paid`;
  const plainMoney = (n: number) => formatINR(n).replace('₹', '');
  const billDateLabel = new Date(`${poToLocalDayKey(billDateOf(po))}T12:00:00`).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const totalOrd = po.lines.reduce((a, l) => a + (l.quantity || 0), 0);
  const totalGot = po.lines.reduce(
    (a, l) => a + Math.min(l.quantity || 0, (po.receivedQty || {})[l.itemId] || 0),
    0
  );
  const unit = po.lines.length === 1 && po.lines[0].unit ? po.lines[0].unit : 'pcs';
  const goodsText = cancelled
    ? 'Cancelled'
    : po.status === 'received'
    ? `Received ${totalGot} of ${totalOrd} ${unit}`
    : po.status === 'partly_received'
    ? `Part received · ${totalGot} of ${totalOrd} ${unit}`
    : `To receive · ${totalOrd} ${unit}`;
  const goodsCls = cancelled
    ? 'text-slate-500'
    : po.status === 'received'
    ? 'text-emerald-700'
    : late
    ? 'text-rose-700'
    : 'text-sky-700';
  const ITEM_GRID = showPrices
    ? 'grid grid-cols-[minmax(0,1fr)_40px_72px_84px] gap-x-1.5'
    : 'grid grid-cols-[minmax(0,1fr)_60px] gap-x-1.5';

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col">
      <div className="bg-white px-2 py-2 flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-lg text-slate-700 shrink-0"
          aria-label="Back"
        >
          ←
        </button>
        <div className="flex-1 min-w-0 pl-1 text-[17px] font-extrabold text-slate-900 truncate">
          {billNo ? `Bill ${billNo}` : 'Bill'}
        </div>
        {pdf}
        {allMenu.length > 0 && (
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-700"
              aria-label="More actions"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 top-11 z-20 w-52 bg-white rounded-xl shadow-xl border border-slate-200 overflow-hidden">
                  {allMenu.map((it) => (
                    <button
                      key={it.label}
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        it.onClick();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-sm font-semibold border-b border-slate-100 hover:bg-slate-50 ${toneCls[it.tone]}`}
                    >
                      {it.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div className={`border-y px-4 py-2.5 flex items-center justify-between gap-3 shrink-0 ${strip.box}`}>
        <span className={`flex items-center gap-2 text-sm font-extrabold min-w-0 ${strip.text}`}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${strip.dot}`} />
          {cancelled ? 'Cancelled' : showPrices ? PO_PAY_STATUS[pos.status].label : PO_STATUS[po.status].label}
          {po.returnStatus && po.returnStatus !== 'none' && (
            <span className="font-semibold">
              · {po.returnStatus === 'fully_returned' ? 'Returned' : 'Partly returned'}
            </span>
          )}
        </span>
        {showPrices && stripRight && (
          <span className={`font-mono text-[15px] font-extrabold whitespace-nowrap ${strip.text}`}>
            {stripRight}
          </span>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-xl mx-auto p-3 space-y-2.5 pb-6">
          <div className="bg-white rounded-2xl border border-slate-200 px-4 divide-y divide-slate-100 text-sm">
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500">Bill no.</span>
              <span className="font-extrabold text-slate-900">{billNo || '—'}</span>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500">Bill date</span>
              <span className="font-bold text-slate-900">{billDateLabel}</span>
            </div>
            <div className="flex justify-between items-start gap-3 py-2.5">
              <span className="text-slate-500 shrink-0">Supplier</span>
              <div className="text-right min-w-0">
                <div className="font-bold text-slate-900 break-words">{po.supplier.name}</div>
                {po.supplier.phone && <div className="text-xs text-slate-500">{po.supplier.phone}</div>}
                {showPrices && supplierDue !== null && supplierDue > 0.009 && (
                  <div className="text-xs font-semibold text-rose-700">
                    you owe {formatINR(supplierDue)} in total
                  </div>
                )}
              </div>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500 shrink-0">Stock</span>
              <span className={`font-semibold text-right min-w-0 break-words ${goodsCls}`}>{goodsText}</span>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div
              className={`${ITEM_GRID} px-4 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500`}
            >
              <span>Item</span>
              <span className="text-right">Qty</span>
              {showPrices && <span className="text-right">Rate</span>}
              {showPrices && <span className="text-right">Amount</span>}
            </div>
            {po.lines.map((l) => {
              const got = (po.receivedQty || {})[l.itemId] || 0;
              const returned = (po.returnedQty || {})[l.itemId];
              const waiting = !cancelled && got < l.quantity - 1e-9;
              return (
                <div
                  key={l.itemId}
                  className={`${ITEM_GRID} px-4 py-2.5 border-b border-slate-100 items-baseline text-xs`}
                >
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 text-[13px] break-words">{l.itemName}</div>
                    {(waiting || returned) ? (
                      <div className="text-[11px] text-slate-500">
                        {waiting ? <span className="text-sky-700">received {got} of {l.quantity}</span> : null}
                        {returned ? (
                          <span className="text-amber-700">{waiting ? ' · ' : ''}returned {returned}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <span className="text-right font-mono">{l.quantity}</span>
                  {showPrices && <span className="text-right font-mono">{plainMoney(l.rate)}</span>}
                  {showPrices && (
                    <span className="text-right font-mono font-bold text-slate-900">{plainMoney(l.amount)}</span>
                  )}
                </div>
              );
            })}
            {showPrices && (
              <div className="px-4 py-2.5 text-sm space-y-1.5">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Total</span>
                  <span className="font-mono font-bold text-slate-900">{formatINR(po.grandTotal)}</span>
                </div>
                {po.returnsTotal ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Returns</span>
                    <span className="font-mono font-bold text-amber-700">− {formatINR(po.returnsTotal)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Paid</span>
                  <span className="font-mono font-bold text-emerald-700">{formatINR(pos.netPaid)}</span>
                </div>
              </div>
            )}
          </div>

          {(po.receipts || []).length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-[13px]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                Deliveries
              </div>
              <div className="space-y-2">
                {po.receipts.map((r) => (
                  <div key={r.id} className="flex gap-2">
                    <span className="text-sky-600">●</span>
                    <span className="text-slate-700 min-w-0">
                      <b>{fmtDateTime(r.receivedAt)}</b> ·{' '}
                      {r.lines.map((l) => `${l.itemName} ${l.quantity}`).join(', ')} · by{' '}
                      {r.receivedByName || '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-[13px]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">History</div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <span className="text-indigo-600">●</span>
                <span className="text-slate-700">
                  Created by <b>{po.createdByName || '—'}</b> · {fmtDateTime(po.createdAt)}
                </span>
              </div>
              {showPrices &&
                payments.map((p) => (
                  <div key={p.id} className="flex gap-2">
                    <span className={p.refund ? 'text-amber-500' : 'text-emerald-600'}>●</span>
                    <span className="text-slate-700 flex-1">
                      {p.refund ? 'Refund received' : 'Paid'} · {fmtDate(p.date)} · {p.mode.toUpperCase()}
                      {p.note ? ` · ${p.note}` : ''}
                    </span>
                    <b className={`font-mono ${p.refund ? 'text-amber-600' : 'text-emerald-700'}`}>
                      {p.refund ? '−' : '+'}
                      {formatINR(p.amount)}
                    </b>
                    {!p.refund && canChangePay && (
                      <span className="flex items-center gap-0.5 -my-1">
                        <button
                          type="button"
                          onClick={() => setEditPay(p)}
                          aria-label="Edit payment"
                          className="w-8 h-8 rounded-lg text-slate-500 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDelPay(p)}
                          aria-label="Remove payment"
                          className="w-8 h-8 rounded-lg text-rose-500 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                ))}
              {returns.map((r) => (
                <div key={r.id} className="flex gap-2">
                  <span className="text-amber-500">●</span>
                  <span className="text-slate-700 flex-1 min-w-0 truncate">
                    Return {r.returnNumber} · {r.lines.map((l) => `${l.itemName} × ${l.quantity}`).join(', ')}
                  </span>
                  {showPrices && <b className="font-mono text-amber-700">{formatINR(r.total)}</b>}
                </div>
              ))}
              {cancelled && (
                <div className="flex gap-2">
                  <span className="text-slate-400">●</span>
                  <span className="text-slate-600">
                    Cancelled{po.cancelReason ? `: ${po.cancelReason}` : ''}
                  </span>
                </div>
              )}
              {showPrices && payments.length === 0 && !cancelled && (
                <div className="flex gap-2 text-slate-500">
                  <span>○</span>
                  <span>No payments yet</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {onReceive && (
        <div className="bg-white border-t border-slate-200 px-3 pt-2.5 shrink-0" style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}>
          <div className="max-w-xl mx-auto">
            <button
              type="button"
              onClick={onReceive}
              className="w-full h-12 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-base font-extrabold"
            >
              Receive goods
            </button>
          </div>
        </div>
      )}

      {editPay && (
        <EditSupplierPaymentSheet
          po={po}
          payment={editPay}
          onClose={() => setEditPay(null)}
          onSave={async (input) => {
            const old = editPay;
            await editPurchasePayment(po.id, old.id, { ...input, groupId: old.groupId });
            await syncCashBank(old.groupId, {
              date: input.date,
              amountDelta: round2(input.amount - old.amount),
            });
            toastMsg('Payment updated', po.poNumber, 'success');
          }}
        />
      )}
      <ConfirmDialog
        open={!!delPay}
        title="Remove this payment?"
        message={
          delPay
            ? `${formatINR(delPay.amount)} paid on ${fmtDate(delPay.date)} will be removed from ${po.poNumber}, and its Cash & Bank entry too. The amount due goes back up.`
            : ''
        }
        confirmLabel="Remove"
        onCancel={() => setDelPay(null)}
        onConfirm={async () => {
          const old = delPay;
          if (!old) return;
          await deletePurchasePayment(po.id, old.id);
          await syncCashBank(old.groupId, { amountDelta: -round2(old.amount) });
          setDelPay(null);
          toastMsg('Payment removed', po.poNumber, 'success');
        }}
      />
    </div>
  );
};

export const EditSupplierSheet: React.FC<{
  supplier: SupplierSummary;
  onClose: () => void;
  onSaved: () => void;
}> = ({ supplier, onClose, onSaved }) => {
  const { saveSupplier } = useTrade();
  const [obType, setObType] = useState<'cr' | 'db'>(supplier.openingDue > 0 ? 'db' : 'cr');
  const [oldDue, setOldDue] = useState(supplier.openingDue ? String(Math.abs(supplier.openingDue)) : '');
  const [phone, setPhone] = useState(supplier.phone || '');
  const [address, setAddress] = useState(supplier.address || '');
  const [gstin, setGstin] = useState(supplier.gstin || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const amt = Math.max(0, Number(oldDue) || 0);
      await saveSupplier({
        docId: supplier.savedId,
        details: {
          name: supplier.name,
          phone: phone.trim(),
          address: address.trim(),
          gstin: gstin.trim(),
        },
        openingDue: obType === 'db' ? amt : -amt,
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save supplier.');
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="sky"
      icon={Pencil}
      title="Edit supplier"
      subtitle={supplier.name}
      footer={
        <PrimaryButton tone="sky" busy={busy} onClick={submit}>
          Save
        </PrimaryButton>
      }
    >
      <Field label="Phone">
        <input
          className={inputCls}
          inputMode="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Optional"
        />
      </Field>
      <Field label="Address">
        <input
          className={inputCls}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="Address, city"
        />
      </Field>
      <Field label="GSTIN">
        <input
          className={inputCls}
          value={gstin}
          onChange={(e) => setGstin(e.target.value.toUpperCase())}
          placeholder="Optional"
        />
      </Field>
      <OpeningBalanceField type={obType} amount={oldDue} onType={setObType} onAmount={setOldDue} />
      <ErrorBox message={error} />
    </Sheet>
  );
};

const rowKey = () => Math.random().toString(36).slice(2);
type NPRow = { key: string; itemId: string; qty: string; rate: string };

export const PurchaseItemPicker: React.FC<{
  exclude: string[];
  rateFor: (id: string) => number;
  lastRate: Map<string, number>;
  title?: string;
  singleSelect?: boolean;
  onClose: () => void;
  onPick: (id: string) => void;
}> = ({ exclude, rateFor, lastRate, title = 'Add item', singleSelect = false, onClose, onPick }) => {
  const { items } = useInventory();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'raw' | 'low'>('all');
  const [added, setAdded] = useState<string[]>([]);
  const list = items
    .filter((i) => {
      if (filter === 'raw' && i.type !== 'raw_material') return false;
      if (filter === 'low' && !(getItemQuantity(i) <= (i.minStock || 0))) return false;
      const s = q.trim().toLowerCase();
      return !s || i.name.toLowerCase().includes(s) || (i.sku || '').toLowerCase().includes(s);
    })
    .sort(
      (a, b) =>
        (a.type === 'raw_material' ? 0 : 1) - (b.type === 'raw_material' ? 0 : 1) ||
        a.name.localeCompare(b.name)
    )
    .slice(0, 60);
  return (
    <Sheet
      open
      onClose={onClose}
      tone="sky"
      icon={Search}
      title={title}
      footer={
        <PrimaryButton tone="indigo" onClick={onClose}>
          {singleSelect ? 'Cancel' : `Done${added.length ? ` (${added.length} added)` : ''}`}
        </PrimaryButton>
      }
    >
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          className={inputCls + ' pl-9'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search items…"
          autoFocus
        />
      </div>
      <div className="flex gap-1.5">
        {(
          [
            ['all', 'All'],
            ['raw', 'Raw Material'],
            ['low', '⚠ Low stock'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={`px-3 py-1.5 rounded-full text-[11px] font-bold border cursor-pointer ${
              filter === id
                ? 'bg-slate-900 text-white border-slate-900'
                : id === 'low'
                ? 'bg-white text-rose-700 border-rose-200'
                : 'bg-white text-slate-600 border-slate-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-[50vh] overflow-y-auto">
        {list.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-400">No items found.</div>
        ) : (
          list.map((i) => {
            const isAdded = exclude.includes(i.id) || added.includes(i.id);
            const low = getItemQuantity(i) <= (i.minStock || 0);
            const lr = lastRate.get(i.id);
            return (
              <button
                key={i.id}
                type="button"
                disabled={isAdded}
                onClick={() => {
                  onPick(i.id);
                  if (!singleSelect) setAdded((a) => [...a, i.id]);
                }}
                className="w-full text-left px-3 py-2.5 flex items-center gap-2 hover:bg-slate-50 cursor-pointer disabled:cursor-default"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-800 truncate">{i.name}</div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {i.category ? `${i.category} · ` : ''}Stock {getItemQuantity(i)} {i.unit}
                    {low ? ' · ⚠ low' : ''}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] text-slate-500">
                    {lr !== undefined ? `₹${lr} last` : rateFor(i.id) ? `₹${rateFor(i.id)}` : ''}
                  </div>
                  <div className={`text-[11px] font-bold ${isAdded ? 'text-slate-400' : 'text-sky-700'}`}>
                    {isAdded ? '✓ Added' : singleSelect ? 'Select' : '＋ Add'}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </Sheet>
  );
};

export const NewPurchasePage: React.FC<{
  lowStock: boolean;
  initialSupplier?: PartyInfo;
  supplierList: SupplierSummary[];
  purchases: Purchase[];
  showPrices: boolean;
  onOpenParty?: (party: UnifiedParty) => void;
  onClose: () => void;
  onSaved: (po: Purchase, warning?: string) => void;
}> = ({
  lowStock,
  initialSupplier,
  supplierList,
  purchases,
  showPrices,
  onOpenParty,
  onClose,
  onSaved,
}) => {
  const { items, showActionToast } = useInventory();
  const { savedSuppliers, createPurchase, receivePurchase, recordPurchasePayment, saveSupplier } =
    useTrade();
  const { permissions, role, realUserUid, realUserName } = useAuth();
  const [payCashAccountId, setPayCashAccountId] = useState('');

  const lastRate = useMemo(() => {
    const map = new Map<string, number>();
    const sorted = [...purchases]
      .filter((p) => p.status !== 'cancelled')
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    for (const p of sorted)
      for (const l of p.lines) if (!map.has(l.itemId) && l.rate > 0) map.set(l.itemId, l.rate);
    return map;
  }, [purchases]);
  const rateFor = (id: string) => {
    const it = items.find((i) => i.id === id);
    return lastRate.get(id) ?? (it?.unitCost || 0);
  };

  const [supplier, setSupplier] = useState<PartyInfo>(
    initialSupplier || { name: '', phone: '', gstin: '', address: '' }
  );
  const [showSupList, setShowSupList] = useState(false);
  const [pickedParty, setPickedParty] = useState<UnifiedParty | null>(null);
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(todayISODate());
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<NPRow[]>(() => {
    if (!lowStock) return [];
    return items
      .filter((i) => getItemQuantity(i) <= (i.minStock || 0) && i.type !== 'finished_good')
      .map((i) => ({
        key: rowKey(),
        itemId: i.id,
        qty: String(Math.max(1, round2((i.minStock || 0) * 2 - getItemQuantity(i)))),
        rate: String(rateFor(i.id) || ''),
      }));
  });
  const [adding, setAdding] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [payType, setPayType] = useState<'none' | 'full' | 'part'>('none');
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState<string>('cash');
  const [error, setError] = useState<string | null>(null);

  const computed = rows.map((r) => {
    const item = items.find((i) => i.id === r.itemId);
    return { r, item, ...calcLine({ quantity: Number(r.qty) || 0, rate: Number(r.rate) || 0 }) };
  });
  const totals = sumLines(computed.filter((c) => c.item));
  const total = totals.grandTotal;
  const paidNow =
    payType === 'full' ? total : payType === 'part' ? Math.min(total, Number(payAmt) || 0) : 0;
  const update = (key: string, patch: Partial<NPRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const { parties: unifiedParties, allAccounts, linkAccounts } = useUnifiedParties({
    supplierList,
    showSupplierAmounts: showPrices,
  });
  const supMatches = useMemo(
    () => searchAndOrderUnifiedParties(unifiedParties, supplier.name, 'purchase', 20),
    [unifiedParties, supplier.name]
  );
  const supNameKey = personNameKey(supplier.name);
  const supPhoneKey = personPhoneKey(supplier.phone);
  const activeUnifiedMatch =
    (pickedParty && pickedParty.nameKey === supNameKey ? pickedParty : null) ||
    (supNameKey ? findMatchingUnifiedParty(unifiedParties, supplier.name, supplier.phone, 'supplier') : null);
  const rawNameConflict = useMemo(() => {
    const nm = supplier.name.trim();
    const nk = personNameKey(nm);
    if (!nk) return null;
    const isExistingSupplier =
      Boolean(pickedParty?.hasSupplier && pickedParty.nameKey === nk) ||
      supplierList.some((s) => personNameKey(s.name) === nk) ||
      savedSuppliers.some((s) => s.nameKey === nk);
    if (isExistingSupplier) return null;
    return findCrossRoleNameConflict(nm, allAccounts);
  }, [supplier.name, pickedParty, supplierList, savedSuppliers, allAccounts]);
  // A name that is already a Customer is not blocked: the supplier is created and linked on save.
  const autoLinkCustomer = useMemo(() => {
    if (!rawNameConflict || rawNameConflict.role !== 'customer') return null;
    if (!canLinkRolePair('supplier', 'customer', role, permissions)) return null;
    if (!canCreatePartyRole('supplier', role, permissions)) return null;
    return (
      allAccounts.find((a) => a.role === 'customer' && a.accountId === rawNameConflict.accountId) || null
    );
  }, [rawNameConflict, allAccounts, role, permissions]);
  const supplierNameConflict = autoLinkCustomer ? null : rawNameConflict;
  const currentDue = supNameKey
    ? supplierList.find(
        (s) =>
          personNameKey(s.name) === supNameKey &&
          (!supPhoneKey || !personPhoneKey(s.phone) || personPhoneKey(s.phone) === supPhoneKey)
      )?.balanceToPay || 0
    : 0;

  const submit = () => {
    setError(null);
    const supTrimmed = supplier.name.trim();
    if (!supTrimmed) return setError('Enter the supplier name.');
    if (supplierNameConflict) return setError(supplierNameConflict.message);
    const filled = rows.filter((r) => r.itemId);
    if (!filled.length) return setError('Add at least one item.');
    if (filled.some((r) => !(Number(r.qty) > 0))) return setError('Enter a quantity on every item.');
    if (payType === 'part' && !(Number(payAmt) > 0)) return setError('Enter the amount paid now.');
    if (typeof navigator !== 'undefined' && !navigator.onLine)
      return setError('No internet connection — nothing was saved. Please try again.');

    const lines: PurchaseLineInput[] = filled.map((r) => ({
      itemId: r.itemId,
      quantity: Number(r.qty),
      rate: Number(r.rate) || 0,
      gstPct: 0,
    }));
    const pay = paidNow;
    const mode = payMode;
    const date = billDate || todayISODate();
    showActionToast('Saving…', `Purchase from ${supTrimmed}`, 'saving');
    onClose();
    const customerToLink = autoLinkCustomer;
    const linkFirst: Promise<void> = customerToLink
      ? (async () => {
          const sup = await saveSupplier({
            details: {
              name: supTrimmed,
              phone: supplier.phone,
              address: supplier.address,
              gstin: supplier.gstin,
            },
          });
          if (!sup) throw new Error('Could not create supplier.');
          await linkAccounts(toPartyLinkMember(customerToLink), {
            role: 'supplier',
            accountId: sup.id,
            altKey: `saved:${sup.id}`,
            name: sup.name,
          });
        })().catch((e: any) =>
          showActionToast('Supplier not linked', e?.message || 'Use "Also a customer" on the supplier page.', 'error')
        )
      : Promise.resolve();
    linkFirst
      .then(() => createPurchase({ supplier, lines, notes }))
      .then(async (po) => {
        let stockMsg = 'Stock added';
        if (permissions.canReceivePurchase) {
          try {
            await receivePurchase(po.id, {
              lines: po.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
              billNumber: billNo.trim() || undefined,
              billDate: date,
            });
          } catch {
            stockMsg = 'Stock NOT added — open the bill and tap Receive';
          }
        } else {
          stockMsg = 'Your role cannot add stock';
        }
        if (pay > 0.009 && permissions.canRecordPurchasePayments) {
          try {
            const linkId = newId();
            await recordPurchasePayment(po.id, {
              amount: round2(pay),
              date,
              mode: mode as any,
              note: 'Paid at purchase',
              groupId: linkId,
            });
            if (payCashAccountId) {
              const msg = await mirrorPaymentsToCashBank(
                { uid: realUserUid, name: realUserName || 'User' },
                [
                  {
                    accountId: payCashAccountId,
                    date,
                    kind: 'out',
                    amount: round2(pay),
                    title: supplier.name.trim() || 'Supplier',
                    note: po.poNumber,
                    linkType: 'supplier_payment',
                    linkId,
                  },
                ]
              );
              if (msg) showActionToast('Saved, but not added to Cash & Bank', msg, 'error');
            }
          } catch (e: any) {
            showActionToast('Payment not saved', e?.message || 'Add it from the supplier page.', 'error');
          }
        }
        onSaved(po, stockMsg === 'Stock added' ? undefined : stockMsg);
      })
      .catch((e: any) =>
        showActionToast('Could not save purchase', e?.message || 'The purchase could not be saved.', 'error')
      );
  };

  return (
    <div className="max-w-3xl mx-auto pb-40 space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-sky-700 cursor-pointer py-1"
        >
          <ChevronRight className="w-4 h-4 rotate-180" />
          <span>Cancel</span>
        </button>
        <div className="flex-1 text-center font-black text-slate-900">
          {lowStock ? 'New Purchase (Low stock)' : 'New Purchase'}
        </div>
        <div className="w-16" />
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2 shadow-2xs">
        <Field label="Supplier *">
          <div className="relative">
            <input
              className={inputCls}
              value={supplier.name}
              placeholder="Search or type supplier name"
              onFocus={() => setShowSupList(true)}
              onBlur={() => setTimeout(() => setShowSupList(false), 150)}
              onChange={(e) => {
                const val = e.target.value;
                setSupplier({ ...supplier, name: val });
                if (pickedParty && personNameKey(val) !== pickedParty.nameKey) {
                  setPickedParty(null);
                }
                setShowSupList(true);
                setError(null);
              }}
            />
            {showSupList && supMatches.length > 0 && (
              <div className="absolute left-0 right-0 mt-1 bg-white rounded-xl shadow-xl border border-slate-200 z-30 max-h-64 overflow-y-auto divide-y divide-slate-100">
                {supMatches.map((p) => (
                  <UnifiedPartyOptionRow
                    key={p.id}
                    party={p}
                    formatMoney={(n) => formatINR(round2(n), Math.abs(round2(n) % 1) > 0.004)}
                    hoverTone="sky"
                    preventBlurOnMouseDown
                    onOpenParty={
                      onOpenParty && p.roles.length >= 2
                        ? (picked) => {
                            setShowSupList(false);
                            onOpenParty(picked);
                          }
                        : undefined
                    }
                    onSelect={(picked) => {
                      setPickedParty(picked);
                      setSupplier({
                        name: picked.name,
                        phone: picked.phone || '',
                        gstin: picked.gstin || '',
                        address: picked.address || '',
                      });
                      setShowSupList(false);
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </Field>
        {onOpenParty && activeUnifiedMatch && activeUnifiedMatch.roles.length >= 2 && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => onOpenParty(activeUnifiedMatch)}
              className="text-xs font-bold text-sky-700 hover:text-sky-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Open party account</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <NameConflictBox conflict={supplierNameConflict} onBeforeOpen={onClose} />
        {autoLinkCustomer && (
          <div className="text-[11px] font-bold text-purple-700">Customer · linked on save</div>
        )}
        {showPrices && currentDue > 0.009 && (
          <div className="text-[11px] font-semibold text-amber-700">
            Already to pay: {formatINR(currentDue, false)}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Phone">
            <input
              className={inputCls}
              inputMode="tel"
              value={supplier.phone || ''}
              onChange={(e) => setSupplier({ ...supplier, phone: e.target.value })}
              placeholder="Optional"
            />
          </Field>
          <Field label="Supplier bill no.">
            <input
              className={inputCls}
              value={billNo}
              onChange={(e) => setBillNo(e.target.value)}
              placeholder="Optional"
            />
          </Field>
        </div>
        <Field label="Bill date">
          <input
            className={inputCls}
            type="date"
            value={billDate}
            onChange={(e) => setBillDate(e.target.value)}
          />
        </Field>
      </div>

      <div className="flex items-center justify-between px-1">
        <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
          Items ({rows.length})
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 cursor-pointer py-1"
        >
          <Search className="w-4 h-4" />
          <span>Add item</span>
        </button>
      </div>

      {rows.length === 0 ? (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="w-full bg-white rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 cursor-pointer hover:bg-slate-50"
        >
          Tap to add items
        </button>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 shadow-2xs">
          <div className="grid grid-cols-3 gap-2 px-3 py-2 bg-slate-50 rounded-t-2xl text-[10px] font-bold uppercase tracking-wider text-slate-500">
            <div>Qty</div>
            <div>Rate</div>
            <div className="text-right">Amount</div>
          </div>
          {computed.map(({ r, item, amount }) => (
            <div key={r.key} className="p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-900 truncate">{item?.name || 'Item'}</div>
                  {item && (
                    <div className="text-[11px] text-slate-400">
                      Stock {getItemQuantity(item)} {item.unit}
                      {getItemQuantity(item) <= (item.minStock || 0) ? ' · ⚠ low' : ''}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                  aria-label="Remove item"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 mt-2 items-center">
                <div className="relative">
                  <input
                    className={inputCls + ' pr-9'}
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={r.qty}
                    placeholder="0"
                    onChange={(e) => update(r.key, { qty: e.target.value })}
                  />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400">
                    {item?.unit}
                  </span>
                </div>
                <input
                  className={inputCls}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={r.rate}
                  placeholder="₹"
                  onChange={(e) => update(r.key, { rate: e.target.value })}
                />
                <div className="text-right font-mono font-bold text-sm tabular-nums text-slate-900">
                  {formatINR(amount, false)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Field label="Notes">
        <input
          className={inputCls}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional"
        />
      </Field>
      <ErrorBox message={error} />

      <div
        className="fixed left-0 right-0 lg:left-64 bottom-0 z-30 bg-white border-t border-slate-200 shadow-[0_-6px_16px_rgba(0,0,0,0.06)]"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="max-w-3xl mx-auto px-4 pt-2 pb-3">
          <div className="flex justify-between text-xs text-slate-500">
            <span>
              {rows.length} item{rows.length === 1 ? '' : 's'}
            </span>
            {permissions.canRecordPurchasePayments && (
              <button
                type="button"
                onClick={() => setPayOpen(true)}
                className="font-semibold text-slate-600 cursor-pointer"
              >
                Paid now: <b className="text-emerald-700">{formatINR(paidNow, false)}</b> ▸
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 mt-1">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Bill total
              </div>
              <div className="text-xl font-black font-mono tabular-nums text-slate-900">
                {formatINR(total, false)}
              </div>
            </div>
            <button
              type="button"
              onClick={submit}
              className="ml-auto px-6 py-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-black text-sm cursor-pointer active:scale-95"
            >
              Save purchase
            </button>
          </div>
        </div>
      </div>

      {adding && (
        <PurchaseItemPicker
          exclude={rows.map((r) => r.itemId)}
          rateFor={rateFor}
          lastRate={lastRate}
          onClose={() => setAdding(false)}
          onPick={(id) =>
            setRows((rs) => [
              ...rs,
              { key: rowKey(), itemId: id, qty: '', rate: String(rateFor(id) || '') },
            ])
          }
        />
      )}

      {payOpen && (
        <Sheet
          open
          onClose={() => setPayOpen(false)}
          tone="emerald"
          icon={Wallet}
          title="Paid now"
          subtitle={`Bill total ${formatINR(total, false)}`}
          footer={
            <PrimaryButton tone="emerald" onClick={() => setPayOpen(false)}>
              Done
            </PrimaryButton>
          }
        >
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ['none', 'Not paid'],
                ['full', 'Full'],
                ['part', 'Part'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPayType(id)}
                className={`py-2.5 rounded-lg text-xs font-bold border cursor-pointer ${
                  payType === id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {payType === 'part' && (
            <Field label="Amount (₹)">
              <input
                className={inputCls}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                value={payAmt}
                onChange={(e) => setPayAmt(e.target.value)}
                autoFocus
              />
            </Field>
          )}
          {payType !== 'none' && (
            <Field label="Paid by">
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  ['cash', 'Cash'],
                  ['upi', 'UPI'],
                  ['bank', 'Bank'],
                  ['cheque', 'Cheque'],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPayMode(id)}
                    className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${
                      payMode === id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {payType !== 'none' && (
            <CashAccountSelect
              mode={payMode}
              value={payCashAccountId}
              onChange={setPayCashAccountId}
              label="Paid from (Cash & Bank)"
            />
          )}
          {payType !== 'none' && total - paidNow > 0.009 && (
            <InfoBox>
              Remaining <b>{formatINR(total - paidNow, false)}</b> goes to{' '}
              {supplier.name.trim() || 'the supplier'}&apos;s account (to pay).
            </InfoBox>
          )}
        </Sheet>
      )}
    </div>
  );
};
