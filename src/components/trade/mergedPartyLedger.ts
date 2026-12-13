import {
  PaymentEntry,
  Purchase,
  PurchaseReturn,
  Ride,
  SalesReturn,
} from '../../types/inventory';
import {
  billRefMapper,
  saleBillNumber,
  statementDayKey,
} from '../../utils/tradeDocuments';
import { formatINR, round2 } from '../../utils/tradeMath';
import type { KhataEntry } from './customerKhata';
import {
  isRoleAmountVisible,
  UnifiedParty,
  UnifiedPartyVisibility,
} from './partyDirectory';
import type { CombinedStatementRawData } from './combinedStatement';

export type MergedLedgerRowKind =
  | 'opening'
  | 'sale'
  | 'purchase'
  | 'customer_payment'
  | 'customer_advance'
  | 'supplier_payment'
  | 'sale_return'
  | 'purchase_return'
  | 'refund'
  | 'ride'
  | 'driver_payment'
  | 'salary'
  | 'staff_payment';

export type MergedLedgerClickTarget =
  | { kind: 'sale'; saleId: string }
  | { kind: 'sale_return'; salesReturn: SalesReturn }
  | { kind: 'purchase'; purchaseId: string }
  | { kind: 'purchase_return'; purchaseReturn: PurchaseReturn }
  | { kind: 'ride'; ride: Ride }
  | null;

export interface MergedLedgerRow {
  id: string;
  rowKind: MergedLedgerRowKind;
  isOpening: boolean;
  date: string; // '' for Start, else YYYY-MM-DD or ISO
  detail: string;
  /** Positive amount in the BILL column (red — raises what they owe / lowers what you owe) */
  billAmount: number;
  /** Positive amount in the PAID column (green for payments received & sale returns; amber for purchases, opening CR, rides, salary) */
  paidAmount: number;
  paidTone: 'emerald' | 'amber' | null;
  /** Running net balance after this row (+ = DB they owe you, - = CR you owe them) */
  runningNet: number;
  clickTarget: MergedLedgerClickTarget;
  /** Attached for customer payments/advances so the ⋮ menu reuses exact CustomerAccountPage actions */
  customerKhataRow?: KhataEntry;
  /** Attached for supplier payments so the ⋮ menu allows Edit / Remove */
  purchasePayment?: { purchase: Purchase; payment: PaymentEntry };
}

export interface MergedPartyPageData {
  visibleNet: number;
  netDisplay: {
    text: string;
    tone: 'rose' | 'amber' | 'neutral';
  };
  stats: {
    sold: number;
    bought: number;
    bills: number;
  };
  rows: MergedLedgerRow[];
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function fmtYmShort(ym?: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  if (!m) return ym || '';
  const idx = Number(m[2]) - 1;
  return `${MONTH_SHORT[idx] || m[2]} ${m[1]}`;
}

export function formatIndianMoney(n: number, withRupee = true): string {
  const v = round2(n);
  const hasDecimals = Math.abs(v % 1) > 0.004;
  if (withRupee) {
    return formatINR(v, hasDecimals);
  }
  return v.toLocaleString('en-IN', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  });
}

export function formatNetBadge(net: number): {
  text: string;
  tone: 'rose' | 'amber' | 'neutral';
} {
  const clean = Math.abs(net) <= 0.009 ? 0 : round2(net);
  if (clean > 0.009) {
    return { text: `${formatIndianMoney(clean, true)} DB`, tone: 'rose' };
  }
  if (clean < -0.009) {
    return { text: `${formatIndianMoney(-clean, true)} CR`, tone: 'amber' };
  }
  return { text: '₹0', tone: 'neutral' };
}

export function fmtLedgerDateDDMMYY(iso?: string): string {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? new Date(`${iso}T12:00:00`)
    : new Date(iso);
  if (isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
}

const billDateOfPurchase = (p: Purchase) =>
  (p.receipts || []).find((r) => r.billDate)?.billDate || p.createdAt;

const payLabelForMode = (mode?: string): string =>
  (mode || 'cash').toLowerCase() === 'cash' ? 'Cash' : 'Bank Account';

const itemsSummaryTimes = (
  lines?: { itemName: string; quantity: number }[]
): string => {
  if (!lines || lines.length === 0) return '';
  const shown = lines.slice(0, 2).map((l) => `${l.itemName} × ${l.quantity}`);
  const extra = lines.length > 2 ? ` +${lines.length - 2}` : '';
  return shown.join(', ') + extra;
};

/**
 * Builds the complete unified party screen model:
 * - Top card net display (₹x DB / ₹x CR / ₹0)
 * - 3 stat tiles (SOLD, BOUGHT, BILLS)
 * - Combined chronological ledger (oldest first, Opening balance at Start, DATE / DETAIL / BILL / PAID / BAL)
 * Respects role visibility permissions strictly.
 */
export function buildMergedPartyPageData(
  party: UnifiedParty,
  visibility: UnifiedPartyVisibility,
  raw: CombinedStatementRawData
): MergedPartyPageData {
  const canCustomer =
    Boolean(party.customerAccount) && isRoleAmountVisible('customer', visibility);
  const canSupplier =
    Boolean(party.supplierSummary) && isRoleAmountVisible('supplier', visibility);
  const canDriver =
    party.driverItems.length > 0 && isRoleAmountVisible('driver', visibility);
  const canStaff =
    party.staffItems.length > 0 && isRoleAmountVisible('staff', visibility);

  const visibleNetRaw = round2(
    (canCustomer ? party.customerDb : 0) -
      (canSupplier ? party.supplierCr : 0) -
      (canDriver ? party.driverCr : 0) -
      (canStaff ? party.staffCr : 0)
  );
  const visibleNet = Math.abs(visibleNetRaw) <= 0.009 ? 0 : visibleNetRaw;

  const sold = canCustomer ? round2(party.customerAccount?.totalBought || 0) : 0;
  const bought = canSupplier ? round2(party.supplierSummary?.totalBought || 0) : 0;
  const bills =
    (canCustomer ? party.customerAccount?.billsCount || 0 : 0) +
    (canSupplier ? party.supplierSummary?.poCount || 0 : 0);

  let openingNet = 0;
  type DatedEntry = {
    sortKey: string;
    order: number;
    row: Omit<MergedLedgerRow, 'runningNet'>;
  };
  const dated: DatedEntry[] = [];
  let seq = 0;

  // 1. Customer entries
  if (canCustomer && party.customerAccount) {
    const ref = billRefMapper(party.customerAccount.sales || []);
    if (Math.abs(party.customerAccount.openingDue || 0) > 0.009) {
      openingNet = round2(openingNet + party.customerAccount.openingDue);
    }

    for (const r of party.customerAccount.khataRows) {
      if (r.isOpening || r.kind === 'advance_use') continue;
      const dk = statementDayKey(r.date) || '1970-01-01';

      if (r.kind === 'bill' && r.sale) {
        const billNo = saleBillNumber(r.sale);
        const refNo = billNo ? `#${billNo}` : r.sale.invoiceNumber;
        const prodText = itemsSummaryTimes(r.sale.lines);
        dated.push({
          sortKey: `${dk}|1`,
          order: seq++,
          row: {
            id: `cust-${r.id}`,
            rowKind: 'sale',
            isOpening: false,
            date: r.date,
            detail: prodText ? `${refNo} · ${prodText}` : refNo,
            billAmount: round2(r.billAmount || 0),
            paidAmount: 0,
            paidTone: null,
            clickTarget: { kind: 'sale', saleId: r.sale.id },
          },
        });
      } else if (r.kind === 'return') {
        const ret = r.salesReturn;
        const isFree = Boolean(ret && (ret.freeReturn || !ret.invoiceNumber));
        const retCode = ret
          ? isFree && ret.returnNo?.trim()
            ? `R ${ret.returnNo.trim()}`
            : ret.returnNumber
          : '';
        const prodText = itemsSummaryTimes(ret?.lines);
        const detail = ret
          ? prodText
            ? `Sale return ${retCode} · ${prodText}`
            : `Sale return ${retCode}`
          : ref(r.detail, 'words');
        dated.push({
          sortKey: `${dk}|3`,
          order: seq++,
          row: {
            id: `cust-${r.id}`,
            rowKind: 'sale_return',
            isOpening: false,
            date: r.date,
            detail,
            billAmount: 0,
            paidAmount: round2(r.paidAmount || 0),
            paidTone: 'emerald',
            clickTarget: ret ? { kind: 'sale_return', salesReturn: ret } : null,
          },
        });
      } else if (r.kind === 'refund') {
        dated.push({
          sortKey: `${dk}|2`,
          order: seq++,
          row: {
            id: `cust-${r.id}`,
            rowKind: 'refund',
            isOpening: false,
            date: r.date,
            detail: ref(r.detail, 'words'),
            billAmount: round2(r.billAmount || 0),
            paidAmount: 0,
            paidTone: null,
            clickTarget: null,
          },
        });
      } else {
        // 'payment' or 'advance': show "Bank Account" or "Cash" with ⋮ menu
        const mode =
          r.paymentEntry?.mode ||
          r.advance?.mode ||
          r.paymentGroup?.[0]?.payment.mode ||
          r.paymentAdvance?.mode ||
          r.paymentAdvances?.[0]?.mode;
        const payLabel = mode
          ? payLabelForMode(mode)
          : r.detail === 'Cash Account'
          ? 'Cash'
          : r.detail;
        dated.push({
          sortKey: `${dk}|2`,
          order: seq++,
          row: {
            id: `cust-${r.id}`,
            rowKind: r.kind === 'advance' ? 'customer_advance' : 'customer_payment',
            isOpening: false,
            date: r.date,
            detail: payLabel,
            billAmount: 0,
            paidAmount: round2(r.paidAmount || 0),
            paidTone: 'emerald',
            clickTarget: null,
            customerKhataRow: r,
          },
        });
      }
    }
  }

  // 2. Supplier entries
  if (canSupplier && party.supplierSummary) {
    const sup = party.supplierSummary;
    if (Math.abs(sup.openingDue || 0) > 0.009) {
      openingNet = round2(openingNet + sup.openingDue);
    }

    const idSet = new Set(sup.purchaseIds);
    const livePurchases = raw.purchases.filter(
      (p) => idSet.has(p.id) && p.status !== 'cancelled'
    );
    const supReturns = raw.purchaseReturns.filter((r) => idSet.has(r.purchaseId));

    for (const p of livePurchases) {
      const bd = billDateOfPurchase(p);
      const dk = statementDayKey(bd) || '1970-01-01';
      const prodText = itemsSummaryTimes(p.lines);

      dated.push({
        sortKey: `${dk}|1`,
        order: seq++,
        row: {
          id: `sup-bill-${p.id}`,
          rowKind: 'purchase',
          isOpening: false,
          date: bd,
          detail: prodText ? `${p.poNumber} · ${prodText}` : p.poNumber,
          billAmount: 0,
          paidAmount: round2(p.grandTotal || 0),
          paidTone: 'amber',
          clickTarget: { kind: 'purchase', purchaseId: p.id },
        },
      });

      for (const pay of p.payments || []) {
        const pdk = statementDayKey(pay.date || p.createdAt) || dk;
        dated.push({
          sortKey: `${pdk}|2`,
          order: seq++,
          row: {
            id: `sup-pay-${p.id}-${pay.id}`,
            rowKind: 'supplier_payment',
            isOpening: false,
            date: pay.date || p.createdAt,
            detail: payLabelForMode(pay.mode),
            billAmount: round2(pay.amount || 0),
            paidAmount: 0,
            paidTone: null,
            clickTarget: null,
            purchasePayment: { purchase: p, payment: pay },
          },
        });
      }

      for (const rf of p.refunds || []) {
        const rdk = statementDayKey(rf.date || p.createdAt) || dk;
        dated.push({
          sortKey: `${rdk}|2`,
          order: seq++,
          row: {
            id: `sup-ref-${p.id}-${rf.id}`,
            rowKind: 'refund',
            isOpening: false,
            date: rf.date || p.createdAt,
            detail: `Refund · ${payLabelForMode(rf.mode)}`,
            billAmount: 0,
            paidAmount: round2(rf.amount || 0),
            paidTone: 'amber',
            clickTarget: { kind: 'purchase', purchaseId: p.id },
          },
        });
      }
    }

    for (const r of supReturns) {
      const dk = statementDayKey(r.date || r.createdAt) || '1970-01-01';
      const prodText = itemsSummaryTimes(r.lines);
      dated.push({
        sortKey: `${dk}|3`,
        order: seq++,
        row: {
          id: `sup-ret-${r.id}`,
          rowKind: 'purchase_return',
          isOpening: false,
          date: r.date || r.createdAt,
          detail: prodText
            ? `Purchase return ${r.returnNumber} · ${prodText}`
            : `Purchase return ${r.returnNumber}`,
          billAmount: round2(r.total || 0),
          paidAmount: 0,
          paidTone: null,
          clickTarget: { kind: 'purchase_return', purchaseReturn: r },
        },
      });
    }
  }

  // 3. Driver rides & payments
  if (canDriver) {
    const uidSet = new Set(party.driverItems.map((d) => d.uid));
    for (const ride of raw.rides) {
      if (!uidSet.has(ride.driverUid) || ride.status !== 'approved') continue;
      const amt = round2(ride.charge || 0);
      if (amt <= 0) continue;
      const dk = statementDayKey(ride.rideDate) || '1970-01-01';
      const stopsText = (ride.stops || [])
        .map((s) => `${s.transportName} (${s.parcels})`)
        .join(', ');
      dated.push({
        sortKey: `${dk}|1`,
        order: seq++,
        row: {
          id: `drv-ride-${ride.id}`,
          rowKind: 'ride',
          isOpening: false,
          date: ride.rideDate,
          detail: stopsText ? `Auto ride · ${stopsText}` : 'Auto ride',
          billAmount: 0,
          paidAmount: amt,
          paidTone: 'amber',
          clickTarget: { kind: 'ride', ride },
        },
      });
    }

    for (const pay of raw.driverPayments) {
      if (!uidSet.has(pay.driverUid)) continue;
      const amt = round2(pay.amount || 0);
      if (amt <= 0) continue;
      const dk = statementDayKey(pay.date) || '1970-01-01';
      dated.push({
        sortKey: `${dk}|2`,
        order: seq++,
        row: {
          id: `drv-pay-${pay.id}`,
          rowKind: 'driver_payment',
          isOpening: false,
          date: pay.date,
          detail: payLabelForMode(pay.mode),
          billAmount: amt,
          paidAmount: 0,
          paidTone: null,
          clickTarget: null,
        },
      });
    }
  }

  // 4. Staff entries
  if (canStaff) {
    const staffIdSet = new Set(party.staffItems.map((s) => s.id));
    for (const e of raw.staffEntries) {
      if (!staffIdSet.has(e.staffId)) continue;
      const amt = round2(e.amount || 0);
      if (amt <= 0) continue;
      const dk = statementDayKey(e.date) || '1970-01-01';

      if (e.kind === 'salary') {
        dated.push({
          sortKey: `${dk}|1`,
          order: seq++,
          row: {
            id: `stf-sal-${e.id}`,
            rowKind: 'salary',
            isOpening: false,
            date: e.date,
            detail: e.month ? `Salary · ${fmtYmShort(e.month)}` : 'Salary',
            billAmount: 0,
            paidAmount: amt,
            paidTone: 'amber',
            clickTarget: null,
          },
        });
      } else if (e.kind === 'work') {
        const workLines = (e.lines || [])
          .slice(0, 2)
          .map((l) => `${l.name} × ${l.qty}`)
          .join(', ');
        const detail = workLines
          ? `Piece work · ${workLines}`
          : e.pieces
          ? `Piece work · ${e.pieces} pcs`
          : 'Piece work';
        dated.push({
          sortKey: `${dk}|1`,
          order: seq++,
          row: {
            id: `stf-work-${e.id}`,
            rowKind: 'salary',
            isOpening: false,
            date: e.date,
            detail,
            billAmount: 0,
            paidAmount: amt,
            paidTone: 'amber',
            clickTarget: null,
          },
        });
      } else {
        dated.push({
          sortKey: `${dk}|2`,
          order: seq++,
          row: {
            id: `stf-pay-${e.id}`,
            rowKind: 'staff_payment',
            isOpening: false,
            date: e.date,
            detail: payLabelForMode(e.mode),
            billAmount: amt,
            paidAmount: 0,
            paidTone: null,
            clickTarget: null,
          },
        });
      }
    }
  }

  dated.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.order - b.order);

  const rows: MergedLedgerRow[] = [];
  let running = 0;

  if (Math.abs(openingNet) > 0.009) {
    running = openingNet;
    rows.push({
      id: 'opening',
      rowKind: 'opening',
      isOpening: true,
      date: '',
      detail: 'Opening balance',
      billAmount: openingNet > 0 ? round2(openingNet) : 0,
      paidAmount: openingNet < 0 ? round2(-openingNet) : 0,
      paidTone: openingNet < 0 ? 'amber' : null,
      runningNet: Math.abs(running) <= 0.009 ? 0 : round2(running),
      clickTarget: null,
    });
  }

  for (const item of dated) {
    running = round2(running + item.row.billAmount - item.row.paidAmount);
    rows.push({
      ...item.row,
      runningNet: Math.abs(running) <= 0.009 ? 0 : running,
    });
  }

  return {
    visibleNet,
    netDisplay: formatNetBadge(visibleNet),
    stats: { sold, bought, bills },
    rows,
  };
}
