// Customer app support: builds the customer-safe copy that the customer app reads
// (customer_portal/{gmail}). Uses the same khata logic as the Customers page
// (buildCustomerAccounts), so the customer sees exactly what you see.
// Never copies cost prices, item ids, stock, staff names or other customers.

import { CustomerAdvance, PartyInfo, PaymentEntry, PaymentMode, Sale, SaleStatus, SalesReturn } from '../../types/inventory';
import { buildCustomerAccounts, CustomerAccount, KhataEntry, SavedCustomer } from './customerKhata';

export const PORTAL_COLLECTION = 'customer_portal';
export const PORTAL_VERSION = 1;

/** Link sent to customers on WhatsApp. Fill in after the customer app is published. */
export const CUSTOMER_APP_URL = '';

export const portalId = (email: string) => (email || '').trim().toLowerCase();
export const isLikelyEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((email || '').trim());

// ---------------------------------------------------------------------------
// Shapes stored in customer_portal/{gmail}
// ---------------------------------------------------------------------------
export interface PortalPayment { id: string; amount: number; date: string; mode: string; note?: string; at?: string; by?: string }
export interface PortalLine { itemName: string; sku?: string; unit: string; quantity: number; rate: number; discountPct: number; amount: number }
export interface PortalBill {
  id: string; invoiceNumber: string; status: string; billDate: string; createdAt: string;
  lines: PortalLine[]; subtotal: number; grandTotal: number; returnsTotal: number; amountPaid: number; refundedTotal: number;
  payments: PortalPayment[]; refunds: PortalPayment[]; notes?: string; vehicleNumber?: string; trackingNumber?: string;
}
export interface PortalReturn {
  id: string; returnNumber: string; saleId: string; invoiceNumber: string; freeReturn?: boolean; returnNo?: string;
  customerKey?: string; savedCustomerId?: string; date: string; createdAt: string; total: number; reason: string;
  lines: { itemName: string; unit: string; quantity: number; rate: number; amount: number }[];
}
export interface PortalAdvance { id: string; partyKey: string; amount: number; remaining: number; forOpening?: boolean; mode: string; date: string; note?: string; createdAt: string }
export interface PortalKhataRow {
  id: string; kind: KhataEntry['kind']; date: string; detail: string; subDetail?: string;
  billAmount: number | null; paidAmount: number | null; infoAmount?: number; balanceAfter: number;
  billId?: string; billIds?: string[]; returnId?: string; advanceId?: string; mode?: string; note?: string;
}
export interface PortalData {
  name: string; phone?: string; city?: string; address?: string; gstin?: string;
  totals: { bought: number; paid: number; returns: number; due: number; invoicesDue: number; advanceLeft: number; billsCount: number; unpaidCount: number; oldestUnpaidDays: number };
  bills: PortalBill[]; returns: PortalReturn[]; advances: PortalAdvance[]; khata: PortalKhataRow[];
}
export interface PortalDoc {
  v: number; email: string; customerKey: string; savedCustomerId?: string; customerName: string;
  enabled: boolean; data: PortalData | null; hash?: string; updatedAt: string;
}

// ---------------------------------------------------------------------------
// Sanitising
// ---------------------------------------------------------------------------

/** Short, stable token instead of the staff user id (keeps one Receive-payment grouped as one row). */
const token = (s?: string) => {
  if (!s) return '';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return 'r' + (h >>> 0).toString(36);
};
const isToken = (s?: string) => !!s && /^r[0-9a-z]+$/.test(s) && s.length <= 8;

const billDateFromNotes = (notes?: string) => (notes || '').match(/Bill Date:\s*(\d{4}-\d{2}-\d{2})/)?.[1] || '';

const toPay = (p: PaymentEntry): PortalPayment => ({
  id: p.id, amount: p.amount || 0, date: p.date || '', mode: p.mode || 'cash', note: p.note || undefined,
  at: p.recordedAt || undefined, by: isToken(p.recordedBy) ? p.recordedBy : token(p.recordedBy) || undefined,
});

export function toPortalBill(s: Sale): PortalBill {
  return {
    id: s.id, invoiceNumber: s.invoiceNumber, status: s.status,
    billDate: billDateFromNotes(s.notes) || s.createdAt, createdAt: s.createdAt,
    lines: (s.lines || []).map((l) => ({ itemName: l.itemName, sku: l.sku || undefined, unit: l.unit, quantity: l.quantity, rate: l.rate, discountPct: l.discountPct || 0, amount: l.amount })),
    subtotal: s.subtotal || 0, grandTotal: s.grandTotal || 0, returnsTotal: s.returnsTotal || 0,
    amountPaid: s.amountPaid || 0, refundedTotal: s.refundedTotal || 0,
    payments: (s.payments || []).map(toPay), refunds: (s.refunds || []).map(toPay),
    notes: s.notes || undefined, vehicleNumber: s.vehicleNumber || undefined, trackingNumber: s.trackingNumber || undefined,
  };
}

export function toPortalReturn(r: SalesReturn): PortalReturn {
  return {
    id: r.id, returnNumber: r.returnNumber, saleId: r.saleId, invoiceNumber: r.invoiceNumber,
    freeReturn: r.freeReturn || undefined, returnNo: r.returnNo || undefined,
    customerKey: r.customerKey || undefined, savedCustomerId: r.savedCustomerId || undefined,
    date: r.date || '', createdAt: r.createdAt, total: r.total || 0, reason: r.reason || '',
    lines: (r.lines || []).map((l: any) => ({ itemName: l.itemName, unit: l.unit, quantity: l.quantity, rate: l.rate, amount: l.amount })),
  };
}

export function toPortalAdvance(a: CustomerAdvance): PortalAdvance {
  return {
    id: a.id,
    partyKey: a.partyKey,
    amount: a.amount || 0,
    remaining: a.remaining || 0,
    ...(a.forOpening ? { forOpening: true } : {}),
    mode: a.mode || 'cash',
    date: a.date || '',
    note: a.note || undefined,
    createdAt: a.createdAt,
  };
}

// Back to the main app's shapes, so buildCustomerAccounts can run on stored + live data alike.
const fromPay = (p: PortalPayment): PaymentEntry => ({ id: p.id, amount: p.amount, date: p.date, mode: p.mode as PaymentMode, note: p.note, recordedBy: p.by || '', recordedAt: p.at || '' });

export function billToSale(b: PortalBill, customer: PartyInfo): Sale {
  return {
    id: b.id, invoiceNumber: b.invoiceNumber, status: b.status as SaleStatus, customer,
    lines: b.lines.map((l) => ({ itemId: '', itemName: l.itemName, sku: l.sku, unit: l.unit, quantity: l.quantity, rate: l.rate, discountPct: l.discountPct, gstPct: 0, taxable: l.amount, gstAmount: 0, amount: l.amount, costPrice: 0 })),
    subtotal: b.subtotal, gstTotal: 0, grandTotal: b.grandTotal, vehicleNumber: b.vehicleNumber, trackingNumber: b.trackingNumber, notes: b.notes,
    payments: b.payments.map(fromPay), amountPaid: b.amountPaid, refunds: b.refunds.map(fromPay), refundedTotal: b.refundedTotal,
    returnedQty: {}, returnsTotal: b.returnsTotal, returnStatus: 'none', paymentStatus: 'unpaid',
    createdBy: '', createdAt: b.createdAt, updatedAt: b.createdAt,
  };
}

/** A live sale, passed through the same sanitising as stored bills (keeps grouping identical). */
export const normaliseSale = (s: Sale): Sale => billToSale(toPortalBill(s), s.customer);

const returnFromPortal = (r: PortalReturn, party: PartyInfo): SalesReturn =>
  ({
    ...r,
    customerName: party.name,
    customerPhone: party.phone || undefined,
    condition: 'good',
    createdBy: '',
    lines: r.lines as any,
  } as unknown as SalesReturn);

const advanceFromPortal = (a: PortalAdvance, party: PartyInfo): CustomerAdvance =>
  ({ ...a, partyName: party.name, partyPhone: party.phone, mode: a.mode as PaymentMode, uses: [], createdBy: '' } as CustomerAdvance);

// ---------------------------------------------------------------------------
// Building the customer copy
// ---------------------------------------------------------------------------

function toPortalRow(r: KhataEntry): PortalKhataRow {
  const mode =
    r.paymentEntry?.mode ||
    r.paymentGroup?.[0]?.payment.mode ||
    r.advance?.mode ||
    r.paymentAdvance?.mode ||
    r.paymentAdvances?.[0]?.mode ||
    (/cash\s+account/i.test(r.detail || '')
      ? 'cash'
      : /bank\s+account/i.test(r.detail || '')
      ? 'bank'
      : /·\s*([A-Za-z]+)/.exec(r.detail || '')?.[1]?.toLowerCase());
  const note = (
    r.paymentEntry?.note ||
    r.paymentGroup?.[0]?.payment.note ||
    r.advance?.note ||
    r.paymentAdvance?.note ||
    ''
  )
    .replace(/\s*·?\s*On-account payment$/, '')
    .trim();
  return {
    id: r.id, kind: r.kind, date: r.date, detail: r.detail, subDetail: r.subDetail,
    billAmount: r.billAmount, paidAmount: r.paidAmount, infoAmount: r.infoAmount, balanceAfter: r.balanceAfter,
    billId: r.kind === 'bill' ? r.sale?.id : undefined,
    billIds: r.paymentGroup && r.paymentGroup.length ? r.paymentGroup.map((x) => x.sale.id) : r.sale ? [r.sale.id] : undefined,
    returnId: r.salesReturn?.id, advanceId: r.advance?.id || r.paymentAdvance?.id, mode: mode || undefined, note: note || undefined,
  };
}

function accountToData(acc: CustomerAccount, returns: SalesReturn[]): PortalData {
  const saleIds = new Set(acc.sales.map((s) => s.id));
  const retIds = new Set(acc.khataRows.map((k) => k.salesReturn?.id).filter((id): id is string => Boolean(id)));
  return {
    name: acc.name, phone: acc.phone || undefined, city: acc.city || undefined, address: acc.address || undefined, gstin: acc.gstin || undefined,
    totals: {
      bought: acc.totalBought, paid: acc.totalPaid, returns: acc.totalReturns, due: acc.balanceDue, invoicesDue: acc.invoicesDue,
      advanceLeft: acc.advanceRemaining, billsCount: acc.billsCount, unpaidCount: acc.unpaidBillsCount, oldestUnpaidDays: acc.oldestUnpaidDays,
    },
    bills: acc.sales.map(toPortalBill),
    returns: returns.filter((r) => (r.saleId && saleIds.has(r.saleId)) || retIds.has(r.id)).map(toPortalReturn),
    advances: acc.advances.map(toPortalAdvance),
    khata: acc.khataRows.map(toPortalRow),
  };
}

function findAccount(accounts: CustomerAccount[], key: string, savedCustomerId?: string) {
  return accounts.find((a) => a.key === key) || (savedCustomerId ? accounts.find((a) => a.savedCustomerId === savedCustomerId) : undefined);
}

/** Full build from complete lists (used when the switch is turned on, or on Refresh). */
export function buildFromAll(
  allSales: Sale[], allReturns: SalesReturn[], allAdvances: CustomerAdvance[], savedCustomers: SavedCustomer[], key: string, savedCustomerId?: string
): { account: CustomerAccount; data: PortalData } | null {
  const sales = allSales.map(normaliseSale);
  const acc = findAccount(buildCustomerAccounts(sales, allReturns, allAdvances, savedCustomers), key, savedCustomerId);
  return acc ? { account: acc, data: accountToData(acc, allReturns) } : null;
}

export interface LiveWindow {
  sales: Sale[]; salesComplete: boolean;
  returns: SalesReturn[]; returnsComplete: boolean;
  advances: CustomerAdvance[]; advancesComplete: boolean;
  savedCustomers: SavedCustomer[];
}

const msOf = (iso?: string) => {
  const t = new Date(iso || '').getTime();
  return Number.isFinite(t) ? t : 0;
};

/**
 * Update a stored copy from what the app has loaded right now (newest sales, returns, advances).
 * Anything older than the loaded window keeps its stored version, so balances stay complete
 * without reading every sale again.
 */
export function updateFromLive(p: PortalDoc, live: LiveWindow): { account: CustomerAccount; data: PortalData } | null {
  if (!p.data) return null;
  const party: PartyInfo = { name: p.data.name, phone: p.data.phone, address: p.data.address, gstin: p.data.gstin };

  const liveSaleIds = new Set(live.sales.map((s) => s.id));
  const oldestLiveSale = live.sales.reduce((m, s) => Math.min(m, msOf(s.createdAt)), Infinity);
  const sales = new Map<string, Sale>();
  for (const b of p.data.bills) {
    const gone = !liveSaleIds.has(b.id) && (live.salesComplete || msOf(b.createdAt) >= oldestLiveSale);
    if (!gone) sales.set(b.id, billToSale(b, party));
  }
  for (const s of live.sales) sales.set(s.id, normaliseSale(s));

  const liveRetIds = new Set(live.returns.map((r) => r.id));
  const oldestLiveRet = live.returns.reduce((m, r) => Math.min(m, msOf(r.createdAt)), Infinity);
  const returns = new Map<string, SalesReturn>();
  for (const r of p.data.returns) {
    const gone = !liveRetIds.has(r.id) && (live.returnsComplete || msOf(r.createdAt) >= oldestLiveRet);
    if (!gone) returns.set(r.id, returnFromPortal(r, party));
  }
  for (const r of live.returns) returns.set(r.id, r);

  const liveAdvIds = new Set(live.advances.map((a) => a.id));
  const oldestLiveAdv = live.advances.reduce((m, a) => Math.min(m, msOf(a.createdAt)), Infinity);
  const advances = new Map<string, CustomerAdvance>();
  for (const a of p.data.advances) {
    const gone = !liveAdvIds.has(a.id) && (live.advancesComplete || msOf(a.createdAt) >= oldestLiveAdv);
    if (!gone) advances.set(a.id, advanceFromPortal(a, party));
  }
  for (const a of live.advances) advances.set(a.id, a);

  const allReturns = [...returns.values()];
  const acc = findAccount(
    buildCustomerAccounts(
      [...sales.values()].sort((a, b) => msOf(b.createdAt) - msOf(a.createdAt)),
      allReturns,
      [...advances.values()],
      live.savedCustomers
    ),
    p.customerKey,
    p.savedCustomerId
  );
  return acc ? { account: acc, data: accountToData(acc, allReturns) } : null;
}

/** Drop undefined values (Firestore rejects them). */
export const clean = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

export function hashData(d: PortalData): string {
  const s = JSON.stringify(d);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ':' + s.length;
}
