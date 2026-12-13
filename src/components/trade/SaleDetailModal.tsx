import React, { useState } from 'react';
import { Eye, MoreVertical, Pencil, Trash2, Undo2 } from 'lucide-react';
import { Sale, SalesReturn } from '../../types/inventory';
import { formatINR, moneyPosition, round2, todayISODate } from '../../utils/tradeMath';
import {
  salesReturnFileName,
  salesReturnPdf,
  salesReturnTitle,
} from '../../utils/tradeDocuments';
import {
  Chip,
  PdfButtons,
  Sheet,
  SmallButton,
  Tone,
  Totals,
  fmtDate,
  fmtDateTime,
} from './TradeUI';

export const SALE_PAY_STATUS: Record<string, { label: string; tone: Tone }> = {
  unpaid: { label: 'Unpaid', tone: 'rose' },
  partly_paid: { label: 'Part paid', tone: 'amber' },
  paid: { label: 'Paid', tone: 'emerald' },
  refund_due: { label: 'Refund due', tone: 'amber' },
};

export type SaleMenuItem = { label: string; tone: 'indigo' | 'amber' | 'rose'; onClick: () => void };

export const saleToLocalDayKey = (iso?: string): string => {
  if (!iso) return todayISODate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return todayISODate();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export function saleBillNo(s: { notes?: string | null }): string {
  const parts = String(s.notes || '').split(' • ');
  for (const p of parts) {
    const x = p.trim();
    if (x.startsWith('Memo / Bill No:')) return x.slice('Memo / Bill No:'.length).trim();
  }
  return '';
}

export function saleBillDay(s: { notes?: string | null }): string {
  for (const p of String(s.notes || '').split(' • ')) {
    const x = p.trim();
    if (x.startsWith('Bill Date:')) {
      const d = x.slice('Bill Date:'.length).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    }
  }
  return '';
}

export function saleDayKey(s: { notes?: string | null; createdAt: string }): string {
  const bd = saleBillDay(s);
  return bd ? saleToLocalDayKey(`${bd}T12:00:00`) : saleToLocalDayKey(s.createdAt);
}

export const SalesReturnDetailSheet: React.FC<{
  r: SalesReturn;
  sale?: Sale;
  canEdit?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onOpenParentSale: (saleId: string) => void;
  onEdit?: (r: SalesReturn) => void;
  onDelete?: (r: SalesReturn) => void;
  onError: (m: string) => void;
}> = ({ r, sale, canEdit, canDelete, onClose, onOpenParentSale, onEdit, onDelete, onError }) => {
  const isFree = Boolean(r.freeReturn || !r.invoiceNumber);
  const retNo = (r.returnNo || '').trim();
  const title = retNo ? `R ${retNo} · Sales Return` : `${r.returnNumber} · Sales Return`;
  const subtitle = isFree ? r.customerName : `${r.customerName} · Against ${r.invoiceNumber}`;

  return (
    <Sheet
      open
      onClose={onClose}
      tone="amber"
      icon={Undo2}
      title={title}
      subtitle={subtitle}
    >
      <div className="flex gap-1.5 flex-wrap">
        <Chip tone={r.condition === 'good' ? 'emerald' : 'rose'}>
          {r.condition === 'good' ? 'Back to stock' : 'Damaged'}
        </Chip>
        {retNo && <Chip tone="amber">Return no. {retNo}</Chip>}
        {!isFree && <Chip tone="slate">Against {r.invoiceNumber}</Chip>}
      </div>

      <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
        {r.lines.map((l) => (
          <div key={l.itemId} className="p-3 text-xs flex justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-slate-800 truncate">{l.itemName}</div>
              <div className="text-slate-500">
                {l.quantity} {l.unit} × {formatINR(l.rate)}
              </div>
            </div>
            <div className="font-bold text-slate-900 shrink-0">{formatINR(l.amount)}</div>
          </div>
        ))}
      </div>

      <Totals rows={[{ label: 'Credit note total', value: formatINR(r.total), bold: true }]} />

      <div className="text-xs text-slate-500 space-y-1">
        <div>
          Reason: <b className="text-slate-800">{r.reason}</b> · {fmtDate(r.date || r.createdAt)} · by{' '}
          {r.createdByName || '—'}
        </div>
        {r.notes && (
          <div>
            Notes: <span className="text-slate-800">{r.notes}</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        <PdfButtons
          build={() => salesReturnPdf(r, sale)}
          fileName={salesReturnFileName(r)}
          title={salesReturnTitle(r)}
          onError={onError}
        />
        {sale && !isFree && (
          <SmallButton icon={Eye} onClick={() => onOpenParentSale(sale.id)}>
            View {sale.invoiceNumber}
          </SmallButton>
        )}
        {canEdit && onEdit && (sale || isFree) && (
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
};

export const SaleDetailPage: React.FC<{
  sale: Sale;
  returns: SalesReturn[];
  billNo: string;
  billDay: string;
  showProfit: boolean;
  customerDue: number | null;
  onOpenKhata?: () => void;
  onReceive?: () => void;
  pdf: React.ReactNode;
  menuItems: SaleMenuItem[];
  menuNote: string;
  onClose: () => void;
}> = ({ sale, returns, billNo, billDay, showProfit, customerDue, onOpenKhata, onReceive, pdf, menuItems, menuNote, onClose }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const pos = moneyPosition(sale);
  const cancelled = sale.status === 'cancelled';
  const cost = sale.lines.reduce((a, l) => a + (l.costPrice || 0) * l.quantity, 0);
  const costMissing = sale.lines.some((l) => l.rate !== 0 && !(l.costPrice > 0));
  const profit = round2(sale.subtotal - cost);
  const payments = [
    ...(sale.payments || []).map((p) => ({ ...p, refund: false })),
    ...(sale.refunds || []).map((p) => ({ ...p, refund: true })),
  ];
  const toneCls: Record<SaleMenuItem['tone'], string> = {
    indigo: 'text-indigo-700',
    amber: 'text-amber-700',
    rose: 'text-rose-600',
  };
  const STRIP: Record<string, { box: string; dot: string; text: string }> = {
    rose: { box: 'bg-rose-50 border-rose-200', dot: 'bg-rose-600', text: 'text-rose-800' },
    amber: { box: 'bg-amber-50 border-amber-200', dot: 'bg-amber-500', text: 'text-amber-800' },
    emerald: { box: 'bg-emerald-50 border-emerald-200', dot: 'bg-emerald-600', text: 'text-emerald-800' },
    slate: { box: 'bg-slate-100 border-slate-200', dot: 'bg-slate-400', text: 'text-slate-700' },
  };
  const strip = STRIP[cancelled ? 'slate' : pos.status === 'paid' ? 'emerald' : pos.status === 'unpaid' ? 'rose' : 'amber'];
  const stripRight = cancelled
    ? ''
    : pos.balance > 0.009
    ? `${formatINR(pos.balance)} due`
    : pos.balance < -0.009
    ? `${formatINR(-pos.balance)} to refund`
    : `${formatINR(pos.netPaid)} received`;
  const plainMoney = (n: number) => formatINR(n).replace('₹', '');
  const billDateLabel = new Date(`${billDay || saleToLocalDayKey(sale.createdAt)}T12:00:00`).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const vehicle = [sale.vehicleNumber, sale.trackingNumber].filter(Boolean).join(' · ') || '—';
  const ITEM_GRID = 'grid grid-cols-[minmax(0,1fr)_40px_72px_84px] gap-x-1.5';

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col">
      {/* Top bar: back, bill no., PDF, Share, menu */}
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
        {(menuItems.length > 0 || menuNote) && (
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
                  {menuItems.map((it) => (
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
                  {menuNote && <div className="px-3.5 py-2 text-[11px] text-slate-400">{menuNote}</div>}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Status strip */}
      <div className={`border-y px-4 py-2.5 flex items-center justify-between gap-3 shrink-0 ${strip.box}`}>
        <span className={`flex items-center gap-2 text-sm font-extrabold min-w-0 ${strip.text}`}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${strip.dot}`} />
          {cancelled ? 'Cancelled' : SALE_PAY_STATUS[pos.status].label}
          {sale.returnStatus && sale.returnStatus !== 'none' && (
            <span className="font-semibold">· {sale.returnStatus === 'fully_returned' ? 'Returned' : 'Partly returned'}</span>
          )}
        </span>
        {stripRight && (
          <span className={`font-mono text-[15px] font-extrabold whitespace-nowrap ${strip.text}`}>{stripRight}</span>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-xl mx-auto p-3 space-y-2.5 pb-6">
          {/* Bill details */}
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
              <span className="text-slate-500 shrink-0">Customer</span>
              <div className="text-right min-w-0">
                {onOpenKhata ? (
                  <button type="button" onClick={onOpenKhata} className="font-bold text-indigo-700 text-right break-words">
                    {sale.customer.name} ›
                  </button>
                ) : (
                  <div className="font-bold text-slate-900 break-words">{sale.customer.name}</div>
                )}
                {sale.customer.phone && <div className="text-xs text-slate-500">{sale.customer.phone}</div>}
                {customerDue !== null && customerDue > 0 && (
                  <div className="text-xs font-semibold text-rose-700">owes {formatINR(customerDue)} in total</div>
                )}
              </div>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500 shrink-0">Vehicle / LR</span>
              <span className="font-semibold text-slate-900 text-right min-w-0 break-words">{vehicle}</span>
            </div>
          </div>

          {/* Items and money */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className={`${ITEM_GRID} px-4 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500`}>
              <span>Item</span>
              <span className="text-right">Qty</span>
              <span className="text-right">Rate</span>
              <span className="text-right">Amount</span>
            </div>
            {sale.lines.map((l) => {
              const returned = (sale.returnedQty || {})[l.itemId];
              return (
                <div key={l.itemId} className={`${ITEM_GRID} px-4 py-2.5 border-b border-slate-100 items-baseline text-xs`}>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 text-[13px] break-words">
                      {l.itemName}
                      {l.rate === 0 && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold align-middle">FREE</span>
                      )}
                    </div>
                    {(l.discountPct || returned) ? (
                      <div className="text-[11px] text-slate-500">
                        {l.discountPct ? `− ${l.discountPct}% disc` : ''}
                        {returned ? (
                          <span className="text-amber-700">{l.discountPct ? ' · ' : ''}returned {returned}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <span className="text-right font-mono">{l.quantity}</span>
                  <span className="text-right font-mono">{l.rate === 0 ? 'FREE' : plainMoney(l.rate)}</span>
                  <span className="text-right font-mono font-bold text-slate-900">{l.rate === 0 ? 'FREE' : plainMoney(l.amount)}</span>
                </div>
              );
            })}
            <div className="px-4 py-2.5 text-sm space-y-1.5">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Total</span>
                <span className="font-mono font-bold text-slate-900">{formatINR(sale.grandTotal)}</span>
              </div>
              {sale.returnsTotal ? (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Returns</span>
                  <span className="font-mono font-bold text-amber-700">− {formatINR(sale.returnsTotal)}</span>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Received</span>
                <span className="font-mono font-bold text-emerald-700">{formatINR(pos.netPaid)}</span>
              </div>
              {showProfit && (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Profit</span>
                  {costMissing ? (
                    <span className="text-amber-700 font-bold">Cost price not set</span>
                  ) : (
                    <span className="font-mono font-bold text-slate-900">
                      {formatINR(profit)} ({sale.subtotal ? round2((profit / sale.subtotal) * 100) : 0}%)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* History */}
          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-[13px]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">History</div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <span className="text-indigo-600">●</span>
                <span className="text-slate-700">
                  Made by <b>{sale.createdByName || '—'}</b> · {fmtDateTime(sale.createdAt)}
                </span>
              </div>
              {payments.map((p) => (
                <div key={p.id} className="flex gap-2">
                  <span className={p.refund ? 'text-amber-500' : 'text-emerald-600'}>●</span>
                  <span className="text-slate-700 flex-1">
                    {p.refund ? 'Refund' : 'Received'} · {fmtDate(p.date)} · {p.mode.toUpperCase()}
                    {p.note ? ` · ${p.note}` : ''}
                  </span>
                  <b className={`font-mono ${p.refund ? 'text-amber-600' : 'text-emerald-700'}`}>
                    {p.refund ? '−' : '+'}
                    {formatINR(p.amount)}
                  </b>
                </div>
              ))}
              {returns.map((r) => (
                <div key={r.id} className="flex gap-2">
                  <span className="text-amber-500">●</span>
                  <span className="text-slate-700 flex-1 min-w-0 truncate">
                    Return {r.returnNumber} · {r.lines.map((l) => `${l.itemName} × ${l.quantity}`).join(', ')}
                  </span>
                  <b className="font-mono text-amber-700">{formatINR(r.total)}</b>
                </div>
              ))}
              {cancelled && (
                <div className="flex gap-2">
                  <span className="text-slate-400">●</span>
                  <span className="text-slate-600">Cancelled{sale.cancelReason ? `: ${sale.cancelReason}` : ''}</span>
                </div>
              )}
              {payments.length === 0 && !cancelled && (
                <div className="flex gap-2 text-slate-500">
                  <span>○</span>
                  <span>No payments yet</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom: receive payment */}
      {onReceive && (
        <div className="bg-white border-t border-slate-200 px-3 pt-2.5 pb-3 shrink-0">
          <div className="max-w-xl mx-auto">
            <button
              type="button"
              onClick={onReceive}
              className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-extrabold"
            >
              ₹ Receive payment
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
