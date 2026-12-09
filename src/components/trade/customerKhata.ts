import { CustomerAdvance, PartyInfo, PaymentEntry, Sale, SalesReturn } from '../../types/inventory';
import { moneyPosition, round2 } from '../../utils/tradeMath';

export interface KhataEntry {
  id: string;
  kind: 'bill' | 'payment' | 'refund' | 'return' | 'advance' | 'advance_use';
  timestamp: string;
  date: string;
  detail: string;
  subDetail?: string;
  billAmount: number | null;
  paidAmount: number | null;
  infoAmount?: number;
  balanceAfter: number;
  sale?: Sale;
  paymentEntry?: PaymentEntry;
  advance?: CustomerAdvance;
  salesReturn?: SalesReturn;
  // The customer's opening balance (first row of the khata)
  isOpening?: boolean;
  // One Receive-payment spread over several bills (and/or advance), shown as a single row
  paymentGroup?: { sale: Sale; payment: PaymentEntry }[];
  paymentAdvance?: CustomerAdvance;
}

// Customer added from the Customers page (stored in the 'customers' collection)
export interface SavedCustomer {
  id: string;
  name: string;
  nameKey: string;
  phone?: string;
  address?: string;
  gstin?: string;
  openingDue?: number; // opening balance: + customer owes you (Db), − you owe the customer (Cr)
  createdAt: string;
  createdBy?: string;
  createdByName?: string;
}

// Same-name check: ignores capitals and extra spaces
export const customerNameKey = (name?: string): string => (name || '').trim().toLowerCase().replace(/\s+/g, ' ');

// Same-phone check: last 10 digits (empty when fewer than 6 digits)
export const customerPhoneKey = (phone?: string): string => {
  const d = (phone || '').replace(/\D/g, '');
  if (d.length < 6) return '';
  return d.length >= 10 ? d.slice(-10) : d;
};

export interface CustomerAccount {
  savedCustomerId?: string;
  openingDue: number;
  key: string;
  name: string;
  phone: string;
  address: string;
  city: string;
  gstin: string;
  party: PartyInfo;
  sales: Sale[];
  unpaidBills: Sale[];
  unpaidBillsCount: number;
  oldestUnpaidDays: number;
  anyPartPaid: boolean;
  advances: CustomerAdvance[];
  advanceRemaining: number;
  invoicesDue: number;
  totalBought: number;
  totalPaid: number;
  totalReturns: number;
  balanceDue: number;
  billsCount: number;
  lastSaleAt: string;
  khataRows: KhataEntry[]; // oldest first
}

// Bill date typed on the sale form is saved in notes as "Bill Date: YYYY-MM-DD"
const billDateFromNotes = (notes?: string): string => {
  const m = (notes || '').match(/Bill Date:\s*(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
};

const normalizePhoneKey = (phone?: string): string => {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 6) return '';
  return `phone:${digits.length >= 10 ? digits.slice(-10) : digits}`;
};

const normalizeNameKey = (name?: string): string => {
  const clean = (name || '').trim().toLowerCase();
  return clean ? `name:${clean}` : '';
};

export const getCustomerKey = (party?: Partial<PartyInfo>): string => {
  const pKey = normalizePhoneKey(party?.phone);
  if (pKey) return pKey;
  const nKey = normalizeNameKey(party?.name);
  return nKey || 'unknown';
};

export const extractCity = (address?: string): string => {
  const raw = (address || '').trim();
  if (!raw) return '';
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  // If formatted like "Street, City" or "Area, City - Pincode", prefer last meaningful segment
  return parts[parts.length - 1];
};

const itemsSummary = (lines: { itemName: string; quantity: number }[]): string => {
  if (!lines || lines.length === 0) return '';
  const shown = lines.slice(0, 2).map((l) => `${l.itemName} × ${l.quantity}`);
  const extra = lines.length > 2 ? ` +${lines.length - 2}` : '';
  return shown.join(', ') + extra;
};

const toMs = (iso?: string): number => {
  if (!iso) return 0;
  const t = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).getTime();
  return Number.isFinite(t) ? t : 0;
};

const fmtCompactRupee = (n: number): string => {
  const v = round2(n);
  return (
    '₹' +
    v.toLocaleString('en-IN', {
      minimumFractionDigits: v % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    })
  );
};

export function buildCustomerAccounts(
  sales: Sale[],
  salesReturns: SalesReturn[],
  customerAdvances: CustomerAdvance[] = [],
  savedCustomers: SavedCustomer[] = []
): CustomerAccount[] {
  // Sales arrive newest-first from Firestore. Group active + cancelled sales cleanly.
  const returnsBySaleId = new Map<string, SalesReturn[]>();
  const freeReturnsList: SalesReturn[] = [];
  salesReturns.forEach((r) => {
    if (r.saleId) {
      const arr = returnsBySaleId.get(r.saleId) || [];
      arr.push(r);
      returnsBySaleId.set(r.saleId, arr);
    } else {
      freeReturnsList.push(r);
    }
  });

  const groups = new Map<
    string,
    {
      key: string;
      name: string;
      phone: string;
      address: string;
      gstin: string;
      sales: Sale[];
      advances: CustomerAdvance[];
      freeReturns: SalesReturn[];
      savedId?: string;
      openingDue?: number;
      openingAt?: string;
    }
  >();

  // First pass: register customer keys from sales (newest first keeps latest contact details)
  for (const s of sales) {
    const key = getCustomerKey(s.customer);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        key,
        name: (s.customer?.name || 'Customer').trim(),
        phone: (s.customer?.phone || '').trim(),
        address: (s.customer?.address || '').trim(),
        gstin: (s.customer?.gstin || '').trim(),
        sales: [s],
        advances: [],
        freeReturns: [],
      });
    } else {
      existing.sales.push(s);
      if (!existing.name && s.customer?.name) existing.name = s.customer.name.trim();
      if (!existing.phone && s.customer?.phone) existing.phone = s.customer.phone.trim();
      if (!existing.address && s.customer?.address) existing.address = s.customer.address.trim();
      if (!existing.gstin && s.customer?.gstin) existing.gstin = s.customer.gstin.trim();
    }
  }

  // Second pass: attach customer advances (create group if party has only advances)
  for (const adv of customerAdvances) {
    const key = adv.partyKey || getCustomerKey({ name: adv.partyName, phone: adv.partyPhone });
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        key,
        name: (adv.partyName || 'Customer').trim(),
        phone: (adv.partyPhone || '').trim(),
        address: '',
        gstin: '',
        sales: [],
        advances: [adv],
        freeReturns: [],
      });
    } else {
      existing.advances.push(adv);
      if (!existing.phone && adv.partyPhone) existing.phone = adv.partyPhone.trim();
    }
  }

  // Saved customers (added from the Customers page) — shown even with no bills yet
  for (const sc of savedCustomers) {
    // If the phone already belongs to a customer with a DIFFERENT name, keep this one separate
    const phoneKey = getCustomerKey({ name: sc.name, phone: sc.phone });
    const clashGroup = groups.get(phoneKey);
    const key =
      clashGroup && customerNameKey(clashGroup.name) !== customerNameKey(sc.name) ? `saved:${sc.id}` : phoneKey;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        key,
        name: (sc.name || 'Customer').trim(),
        phone: (sc.phone || '').trim(),
        address: (sc.address || '').trim(),
        gstin: (sc.gstin || '').trim(),
        sales: [],
        advances: [],
        freeReturns: [],
        savedId: sc.id,
        openingDue: sc.openingDue || 0,
        openingAt: sc.createdAt,
      });
    } else {
      existing.savedId = sc.id;
      existing.openingDue = sc.openingDue || 0;
      existing.openingAt = sc.createdAt;
      if (!existing.phone && sc.phone) existing.phone = sc.phone.trim();
      if (!existing.address && sc.address) existing.address = sc.address.trim();
      if (!existing.gstin && sc.gstin) existing.gstin = sc.gstin.trim();
    }
  }

  // Third pass: same customer saved once WITHOUT phone (name only) and later WITH phone.
  // Merge the name-only entries into the phone customer when exactly one phone customer has that name.
  const phoneKeysByName = new Map<string, string[]>();
  for (const g of groups.values()) {
    if (!g.key.startsWith('phone:')) continue;
    const n = (g.name || '').trim().toLowerCase();
    if (!n) continue;
    const arr = phoneKeysByName.get(n) || [];
    arr.push(g.key);
    phoneKeysByName.set(n, arr);
  }
  for (const [k, g] of Array.from(groups.entries())) {
    if (!k.startsWith('name:')) continue;
    const targets = phoneKeysByName.get(k.slice(5));
    if (!targets || targets.length !== 1) continue;
    const target = groups.get(targets[0]);
    if (!target) continue;
    target.sales.push(...g.sales);
    target.advances.push(...g.advances);
    target.freeReturns.push(...g.freeReturns);
    if (!target.address && g.address) target.address = g.address;
    if (!target.gstin && g.gstin) target.gstin = g.gstin;
    if (!target.savedId && g.savedId) target.savedId = g.savedId;
    if (!target.openingDue && g.openingDue) {
      target.openingDue = g.openingDue;
      target.openingAt = g.openingAt;
    }
    target.sales.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    target.advances.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
    groups.delete(k);
  }

  // Fourth pass: attach free (unlinked) sales returns by savedCustomerId or customerKey
  for (const ret of freeReturnsList) {
    let target = ret.savedCustomerId
      ? Array.from(groups.values()).find((g) => g.savedId === ret.savedCustomerId)
      : undefined;
    const rKey = ret.customerKey || getCustomerKey({ name: ret.customerName, phone: ret.customerPhone });
    const computedKey = getCustomerKey({ name: ret.customerName, phone: ret.customerPhone });
    if (!target) {
      target = groups.get(rKey) || groups.get(computedKey);
    }
    if (!target && rKey.startsWith('name:')) {
      const targets = phoneKeysByName.get(rKey.slice(5));
      if (targets && targets.length === 1) target = groups.get(targets[0]);
    }
    if (!target && computedKey.startsWith('name:')) {
      const targets = phoneKeysByName.get(computedKey.slice(5));
      if (targets && targets.length === 1) target = groups.get(targets[0]);
    }
    if (target) {
      target.freeReturns.push(ret);
      if (!target.phone && ret.customerPhone) target.phone = ret.customerPhone.trim();
    } else {
      const newKey = rKey || computedKey;
      groups.set(newKey, {
        key: newKey,
        name: (ret.customerName || 'Customer').trim(),
        phone: (ret.customerPhone || '').trim(),
        address: '',
        gstin: '',
        sales: [],
        advances: [],
        freeReturns: [ret],
        savedId: ret.savedCustomerId || undefined,
      });
    }
  }

  const nowMs = Date.now();
  const result: CustomerAccount[] = [];

  for (const g of groups.values()) {
    const liveSales = g.sales.filter((s) => s.status !== 'cancelled');
    let totalBought = 0;
    let totalPaid = 0;
    let totalReturns = 0;
    let rawInvoicesDue = 0;

    const unpaidBills: Sale[] = [];
    let anyPartPaid = false;
    let oldestUnpaidMs = Infinity;

    const rawEvents: Omit<KhataEntry, 'balanceAfter'>[] = [];

    // Opening balance: + = customer owes you (Db), − = you owe the customer (Cr). Always the first row.
    const openingDue = round2(g.openingDue || 0);
    if (Math.abs(openingDue) > 0.009) {
      rawInvoicesDue = round2(rawInvoicesDue + openingDue);
      rawEvents.push({
        id: `opening-${g.savedId || g.key}`,
        kind: openingDue > 0 ? 'bill' : 'payment',
        timestamp: '2000-01-01T00:00:00',
        date: '',
        detail: 'Opening balance',
        billAmount: openingDue > 0 ? openingDue : null,
        paidAmount: openingDue < 0 ? -openingDue : null,
        isOpening: true,
      });
    }

    for (const s of liveSales) {
      const pos = moneyPosition(s);
      const advancePaidOnSale = round2(
        (s.payments || [])
          .filter((p) => p.mode === 'advance')
          .reduce((a, p) => a + (p.amount || 0), 0)
      );
      totalBought = round2(totalBought + (s.grandTotal || 0));
      totalPaid = round2(totalPaid + (pos.netPaid - advancePaidOnSale));
      totalReturns = round2(totalReturns + (s.returnsTotal || 0));
      rawInvoicesDue = round2(rawInvoicesDue + pos.balance);

      if (pos.balance > 0.009) {
        unpaidBills.push(s);
        if (pos.status === 'partly_paid') anyPartPaid = true;
        const createdMs = toMs(s.createdAt);
        if (createdMs > 0 && createdMs < oldestUnpaidMs) {
          oldestUnpaidMs = createdMs;
        }
      }

      const prodText = itemsSummary(s.lines);
      // Show and order the bill by its bill date (time of day kept from when it was saved)
      const bd = billDateFromNotes(s.notes);
      let billTs = s.createdAt;
      if (bd) {
        const c = new Date(s.createdAt);
        const hh = isNaN(c.getTime()) ? '12:00:00' : `${String(c.getHours()).padStart(2, '0')}:${String(c.getMinutes()).padStart(2, '0')}:${String(c.getSeconds()).padStart(2, '0')}`;
        billTs = `${bd}T${hh}`;
      }
      rawEvents.push({
        id: `bill-${s.id}`,
        kind: 'bill',
        timestamp: billTs,
        date: billTs,
        detail: prodText ? `${s.invoiceNumber} · ${prodText}` : s.invoiceNumber,
        billAmount: round2(s.grandTotal || 0),
        paidAmount: null,
        sale: s,
      });

      const modeLabel = (mode?: string): string => {
        switch ((mode || 'cash').toLowerCase()) {
          case 'cash':
            return 'Cash';
          case 'upi':
            return 'UPI';
          case 'bank':
            return 'Bank';
          case 'cheque':
            return 'Cheque';
          case 'advance':
            return 'Advance';
          default:
            return 'Other';
        }
      };

      for (const p of s.payments || []) {
        if (p.mode === 'advance') {
          rawEvents.push({
            id: `pay-${s.id}-${p.id}`,
            kind: 'advance_use',
            timestamp: p.recordedAt || (p.date && p.date.length === 10 ? `${p.date}T12:00:00` : s.createdAt),
            date: p.date || s.createdAt,
            detail: `Advance used on ${s.invoiceNumber}`,
            subDetail: p.note && p.note !== 'Advance adjusted' ? p.note : undefined,
            billAmount: null,
            paidAmount: null,
            infoAmount: round2(p.amount || 0),
            sale: s,
            paymentEntry: p,
          });
        } else {
          rawEvents.push({
            id: `pay-${s.id}-${p.id}`,
            kind: 'payment',
            timestamp: p.date && p.date.length === 10 ? `${p.date}T12:00:00` : p.date || s.createdAt,
            date: p.date || s.createdAt,
            detail: `Payment · ${modeLabel(p.mode)}`,
            subDetail: `${s.invoiceNumber}${p.note ? ` · ${p.note}` : ''}`,
            billAmount: null,
            paidAmount: round2(p.amount || 0),
            sale: s,
            paymentEntry: p,
          });
        }
      }

      for (const rf of s.refunds || []) {
        rawEvents.push({
          id: `ref-${s.id}-${rf.id}`,
          kind: 'refund',
          timestamp: rf.date && rf.date.length === 10 ? `${rf.date}T12:00:00` : rf.date || s.createdAt,
          date: rf.date || s.createdAt,
          detail: `Refund · ${modeLabel(rf.mode)}`,
          subDetail: `${s.invoiceNumber}${rf.note ? ` · ${rf.note}` : ''}`,
          billAmount: round2(rf.amount || 0),
          paidAmount: null,
          sale: s,
        });
      }

      const linkedReturns = returnsBySaleId.get(s.id) || [];
      for (const ret of linkedReturns) {
        rawEvents.push({
          id: `ret-${ret.id}`,
          kind: 'return',
          timestamp: ret.createdAt || (ret.date ? `${ret.date}T12:00:00` : s.createdAt),
          date: ret.date || ret.createdAt,
          detail: `Return ${ret.returnNumber}`,
          subDetail: `${ret.invoiceNumber} · ${ret.reason || 'Credit note'}`,
          billAmount: null,
          paidAmount: round2(ret.total || 0),
          sale: s,
          salesReturn: ret,
        });
      }
    }

    for (const ret of g.freeReturns) {
      const retAmount = round2(ret.total || 0);
      totalReturns = round2(totalReturns + retAmount);
      rawInvoicesDue = round2(rawInvoicesDue - retAmount);
      const retSummary = itemsSummary(ret.lines);
      const c = new Date(ret.createdAt);
      const hh = isNaN(c.getTime())
        ? '12:00:00'
        : `${String(c.getHours()).padStart(2, '0')}:${String(c.getMinutes()).padStart(2, '0')}:${String(c.getSeconds()).padStart(2, '0')}`;
      const retTs =
        ret.date && /^\d{4}-\d{2}-\d{2}$/.test(ret.date)
          ? `${ret.date}T${hh}`
          : ret.createdAt || ret.date;
      const retNo = (ret.returnNo || '').trim();
      rawEvents.push({
        id: `ret-${ret.id}`,
        kind: 'return',
        timestamp: retTs,
        date: ret.date || ret.createdAt,
        detail: retNo ? `Sale return R ${retNo}` : `Sale return ${ret.returnNumber}`,
        subDetail: retSummary || ret.reason || undefined,
        billAmount: null,
        paidAmount: retAmount,
        salesReturn: ret,
      });
    }

    const advModeLabel = (mode?: string): string => {
      switch ((mode || 'cash').toLowerCase()) {
        case 'cash':
          return 'Cash';
        case 'upi':
          return 'UPI';
        case 'bank':
          return 'Bank';
        case 'cheque':
          return 'Cheque';
        default:
          return 'Other';
      }
    };

    let advanceRemaining = 0;
    for (const adv of g.advances) {
      totalPaid = round2(totalPaid + (adv.amount || 0));
      advanceRemaining = round2(advanceRemaining + Math.max(0, adv.remaining || 0));
      const remPart =
        (adv.remaining || 0) > 0.009
          ? `${fmtCompactRupee(adv.remaining)} left`
          : 'Fully used';
      rawEvents.push({
        id: `adv-${adv.id}`,
        kind: 'advance',
        timestamp: adv.date && adv.date.length === 10 ? `${adv.date}T12:00:00` : adv.createdAt,
        date: adv.date || adv.createdAt,
        detail: `Advance received · ${advModeLabel(adv.mode)}`,
        subDetail: [remPart, adv.note].filter(Boolean).join(' · '),
        billAmount: null,
        paidAmount: round2(adv.amount || 0),
        advance: adv,
      });
    }

    // One payment line that cleared several bills and/or left an advance -> show it as ONE payment row.
    // Entries with groupId group strictly by groupId so two separate lines for the
    // same customer (even same mode/date/note) never merge into one row.
    const groupBuckets = new Map<string, Omit<KhataEntry, 'balanceAfter'>[]>();
    for (const ev of rawEvents) {
      let bucketKey: string | null = null;
      if (ev.kind === 'payment' && ev.paymentEntry && ev.sale) {
        const p = ev.paymentEntry;
        if (p.groupId) {
          bucketKey = `grp:${p.groupId}`;
        } else if ((p.note || '').includes('On-account payment')) {
          const recMs = toMs(p.recordedAt || '');
          bucketKey = [p.date, p.mode, p.note, p.recordedBy, Math.round(recMs / 120000)].join('|');
        }
      } else if (ev.kind === 'advance' && ev.advance?.groupId) {
        bucketKey = `grp:${ev.advance.groupId}`;
      }
      if (!bucketKey) continue;
      const arr = groupBuckets.get(bucketKey) || [];
      arr.push(ev);
      groupBuckets.set(bucketKey, arr);
    }
    const groupedIds = new Set<string>();
    const mergedEvents: Omit<KhataEntry, 'balanceAfter'>[] = [];
    for (const list of groupBuckets.values()) {
      if (list.length < 2) continue;
      const saleEvents = list.filter((e) => e.kind === 'payment' && e.sale && e.paymentEntry);
      const advEvent = list.find((e) => e.kind === 'advance' && e.advance);
      const primary = saleEvents[0] || list[0];
      const parts = saleEvents.map((e) => ({ sale: e.sale as Sale, payment: e.paymentEntry as PaymentEntry }));
      const adv = advEvent?.advance;
      const mode = primary.paymentEntry?.mode || adv?.mode || 'cash';
      const rawNote = primary.paymentEntry?.note || adv?.note || '';
      const extraNote = rawNote.replace(/\s*·?\s*On-account payment$/, '').trim();
      const invPart = parts.map((x) => x.sale.invoiceNumber).filter(Boolean).join(', ');
      const advPart = adv ? `${fmtCompactRupee(adv.amount)} advance` : '';
      const wherePart = [invPart, advPart].filter(Boolean).join(' + ');
      list.forEach((e) => groupedIds.add(e.id));
      mergedEvents.push({
        id: `paygroup-${primary.id}`,
        kind: 'payment',
        timestamp: primary.timestamp,
        date: primary.date,
        detail: `Payment · ${advModeLabel(mode)}`,
        subDetail: wherePart + (extraNote ? (wherePart ? ` · ${extraNote}` : extraNote) : ''),
        billAmount: null,
        paidAmount: round2(list.reduce((a, e) => a + (e.paidAmount || 0), 0)),
        paymentGroup: parts,
        ...(adv ? { paymentAdvance: adv } : {}),
      });
    }
    const finalEvents = rawEvents.filter((e) => !groupedIds.has(e.id)).concat(mergedEvents);

    // Compute running balance chronologically oldest -> newest, then reverse to newest-first
    const kindOrder: Record<KhataEntry['kind'], number> = {
      bill: 0,
      return: 1,
      advance: 2,
      advance_use: 3,
      payment: 4,
      refund: 5,
    };
    // Same day: bill first, then returns/advances/payments; otherwise by time
    const dayOf = (ts: string) => {
      const d = new Date(toMs(ts));
      return isNaN(d.getTime()) ? 0 : d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    };
    const chronological = [...finalEvents].sort((a, b) => {
      const dayDiff = dayOf(a.timestamp) - dayOf(b.timestamp);
      if (dayDiff !== 0) return dayDiff;
      const kindDiff = kindOrder[a.kind] - kindOrder[b.kind];
      if (kindDiff !== 0) return kindDiff;
      return toMs(a.timestamp) - toMs(b.timestamp);
    });

    let running = 0;
    const withBalance: KhataEntry[] = chronological.map((ev) => {
      if (ev.billAmount) running = round2(running + ev.billAmount);
      if (ev.paidAmount) running = round2(running - ev.paidAmount);
      return { ...ev, balanceAfter: running };
    });

    // Oldest entry on top, newest at the bottom (like a khata book)
    const khataRows = withBalance;
    const rawNetDue = round2(rawInvoicesDue - advanceRemaining);
    const invoicesDue = Math.abs(rawInvoicesDue) <= 0.009 ? 0 : rawInvoicesDue;
    const balanceDue = Math.abs(rawNetDue) <= 0.009 ? 0 : rawNetDue;
    const oldestUnpaidDays =
      oldestUnpaidMs < Infinity
        ? Math.max(0, Math.floor((nowMs - oldestUnpaidMs) / 86400000))
        : 0;

    const latestFromSales = g.sales.reduce(
      (best, s) => (toMs(s.createdAt) > toMs(best) ? s.createdAt : best),
      g.sales[0]?.createdAt || ''
    );
    const latestFromAdv = g.advances.reduce(
      (best, a) => (toMs(a.createdAt) > toMs(best) ? a.createdAt : best),
      g.advances[0]?.createdAt || ''
    );
    const latestFromRet = g.freeReturns.reduce(
      (best, r) => (toMs(r.createdAt) > toMs(best) ? r.createdAt : best),
      g.freeReturns[0]?.createdAt || ''
    );
    let lastSaleAt = toMs(latestFromAdv) > toMs(latestFromSales) ? latestFromAdv : latestFromSales;
    if (toMs(latestFromRet) > toMs(lastSaleAt)) lastSaleAt = latestFromRet;

    result.push({
      savedCustomerId: g.savedId,
      openingDue: round2(g.openingDue || 0),
      key: g.key,
      name: g.name || 'Customer',
      phone: g.phone,
      address: g.address,
      city: extractCity(g.address),
      gstin: g.gstin,
      party: {
        name: g.name || 'Customer',
        phone: g.phone || undefined,
        address: g.address || undefined,
        gstin: g.gstin || undefined,
      },
      sales: g.sales,
      unpaidBills: [...unpaidBills].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt)),
      unpaidBillsCount: unpaidBills.length,
      oldestUnpaidDays,
      anyPartPaid,
      advances: g.advances,
      advanceRemaining,
      invoicesDue,
      totalBought,
      totalPaid,
      totalReturns,
      balanceDue,
      billsCount: liveSales.length,
      lastSaleAt,
      khataRows,
    });
  }

  return result;
}
