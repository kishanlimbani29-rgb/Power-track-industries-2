import { Purchase } from '../../types/inventory';
import { moneyPosition, round2 } from '../../utils/tradeMath';
import { customerNameKey } from './customerKhata';

export interface SavedSupplierSummaryInput {
  id: string;
  name: string;
  nameKey: string;
  phone?: string;
  address?: string;
  gstin?: string;
  openingDue?: number;
}

export interface SupplierSummary {
  key: string;
  purchaseIds: string[];
  name: string;
  phone: string;
  poCount: number;
  totalBought: number;
  balanceToPay: number;
  billsToPay: number;
  /** Signed supplier balance: + you owe them (Cr), − they owe you (Db). */
  signedBalance: number;
  openingDue: number; // + supplier owes you (Db), − you owe the supplier (Cr)
  savedId?: string;
  address: string;
  gstin: string;
}

const normPhoneDigits = (phone?: string): string => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
};

export function buildSupplierSummaries(
  purchases: Purchase[],
  savedSuppliers: SavedSupplierSummaryInput[] = []
): SupplierSummary[] {
  const map = new Map<string, SupplierSummary & { _signedBills: number }>();
  const nameToKey = new Map<string, string>();

  // First pass for purchases with phone so name-only matches can link when clean
  for (const p of purchases) {
    if (p.status === 'cancelled') continue;
    const phoneDigits = normPhoneDigits(p.supplier.phone);
    const normName = p.supplier.name.trim().toLowerCase();
    if (phoneDigits && normName && !nameToKey.has(normName)) {
      nameToKey.set(normName, `phone:${phoneDigits}`);
    }
  }

  for (const p of purchases) {
    if (p.status === 'cancelled') continue;
    const phoneDigits = normPhoneDigits(p.supplier.phone);
    const normName = p.supplier.name.trim().toLowerCase();
    const key = phoneDigits
      ? `phone:${phoneDigits}`
      : nameToKey.get(normName) || `name:${normName || 'unknown'}`;

    const pos = moneyPosition(p);
    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        name: p.supplier.name.trim() || 'Supplier',
        phone: p.supplier.phone?.trim() || '',
        purchaseIds: [],
        poCount: 0,
        totalBought: 0,
        balanceToPay: 0,
        billsToPay: 0,
        signedBalance: 0,
        _signedBills: 0,
        openingDue: 0,
        address: '',
        gstin: '',
      };
      map.set(key, entry);
    } else if (!entry.phone && p.supplier.phone?.trim()) {
      entry.phone = p.supplier.phone.trim();
    }
    entry.poCount += 1;
    entry.purchaseIds.push(p.id);
    entry.totalBought = round2(entry.totalBought + (p.grandTotal || 0));
    entry.billsToPay = round2(entry.billsToPay + Math.max(0, pos.balance));
    entry._signedBills = round2(entry._signedBills + pos.balance);
  }

  // Saved suppliers: details and opening balance (also suppliers with no bill yet)
  const used = new Set<string>();
  for (const e of map.values()) {
    const ek = customerNameKey(e.name);
    const sv = savedSuppliers.find((x) => x.nameKey === ek);
    if (sv) {
      used.add(sv.id);
      e.savedId = sv.id;
      e.openingDue = sv.openingDue || 0;
      e.address = sv.address || '';
      e.gstin = sv.gstin || '';
      if (sv.phone) e.phone = sv.phone;
    }
  }
  for (const sv of savedSuppliers) {
    if (used.has(sv.id)) continue;
    map.set(`saved:${sv.id}`, {
      key: `saved:${sv.id}`,
      purchaseIds: [],
      name: sv.name,
      phone: sv.phone || '',
      poCount: 0,
      totalBought: 0,
      balanceToPay: 0,
      billsToPay: 0,
      signedBalance: 0,
      _signedBills: 0,
      openingDue: sv.openingDue || 0,
      savedId: sv.id,
      address: sv.address || '',
      gstin: sv.gstin || '',
    });
  }
  for (const e of map.values()) {
    e.balanceToPay = round2(e.billsToPay - e.openingDue);
    e.signedBalance = round2(e._signedBills - e.openingDue);
  }

  return Array.from(map.values())
    .map(({ _signedBills: _, ...rest }) => rest)
    .sort(
    (a, b) =>
      b.balanceToPay - a.balanceToPay ||
      b.totalBought - a.totalBought ||
      a.name.localeCompare(b.name)
  );
}

const billDateOf = (p: Purchase) => (p.receipts || []).find((r) => r.billDate)?.billDate || p.createdAt;

const SUPPLIER_MODE_LABEL: Record<string, string> = {
  cash: 'Cash',
  upi: 'UPI',
  bank: 'Bank',
  cheque: 'Cheque',
};

/**
 * Pure supplier ledger rows (oldest first) matching SupplierAccountPage's statement calculation.
 * Credit = you owe supplier more; Debit = you owe supplier less; owed = running balance (+ you owe).
 */
export function buildSupplierStatementRows(
  supplier: Pick<SupplierSummary, 'purchaseIds' | 'openingDue'>,
  allPurchases: Purchase[],
  allPurchaseReturns: import('../../types/inventory').PurchaseReturn[]
): import('../../utils/tradeDocuments').SupplierStatementRow[] {
  const idSet = new Set(supplier.purchaseIds);
  const live = allPurchases.filter((p) => idSet.has(p.id) && p.status !== 'cancelled');
  const returns = allPurchaseReturns.filter((r) => idSet.has(r.purchaseId));

  type RawEvent = {
    ts: string;
    date: string;
    docNo: string;
    type: string;
    account: string;
    notes: string[];
    items: { name: string; quantity: number; rate: number; amount: number }[];
    credit: number;
    debit: number;
  };

  const ev: RawEvent[] = [];

  for (const p of live) {
    const bd = billDateOf(p);
    const billNo = (p.receipts || []).find((r) => r.billNumber)?.billNumber || '';
    ev.push({
      ts: /^\d{4}-\d{2}-\d{2}$/.test(bd) ? `${bd}T00:00:00` : bd,
      date: bd,
      docNo: billNo,
      type: 'Purc',
      account: 'Purchase A/c.',
      notes: [],
      items: p.lines.map((l) => ({
        name: l.itemName,
        quantity: l.quantity,
        rate: l.rate,
        amount: l.amount,
      })),
      credit: p.grandTotal || 0,
      debit: 0,
    });
    for (const pay of p.payments || []) {
      const modeLabel = SUPPLIER_MODE_LABEL[pay.mode || 'cash'] || 'Cash';
      ev.push({
        ts: pay.date && pay.date.length === 10 ? `${pay.date}T12:00:00` : pay.date || p.createdAt,
        date: pay.date || p.createdAt,
        docNo: '',
        type: 'Pymt',
        account: `${modeLabel} Account`,
        notes: billNo
          ? [`Against Bill ${billNo}${pay.note ? ` · ${pay.note}` : ''}`]
          : pay.note
          ? [pay.note]
          : [],
        items: [],
        credit: 0,
        debit: pay.amount || 0,
      });
    }
    for (const rf of p.refunds || []) {
      ev.push({
        ts: rf.date && rf.date.length === 10 ? `${rf.date}T12:00:00` : rf.date || p.createdAt,
        date: rf.date || p.createdAt,
        docNo: '',
        type: 'Rcpt',
        account: 'Refund received',
        notes: billNo ? [`Against Bill ${billNo}`] : [],
        items: [],
        credit: rf.amount || 0,
        debit: 0,
      });
    }
  }

  for (const r of returns) {
    ev.push({
      ts: r.date && r.date.length === 10 ? `${r.date}T18:00:00` : r.date || r.createdAt,
      date: r.date || r.createdAt,
      docNo: r.returnNumber,
      type: 'PRet',
      account: 'Purchase Return',
      notes: [],
      items: r.lines.map((l) => ({
        name: l.itemName,
        quantity: l.quantity,
        rate: l.rate || 0,
        amount: l.amount || (l.rate || 0) * l.quantity,
      })),
      credit: 0,
      debit: r.total || 0,
    });
  }

  if (Math.abs(supplier.openingDue || 0) > 0.009) {
    ev.push({
      ts: '1970-01-01T00:00:00',
      date: '',
      docNo: '',
      type: '',
      account: 'Opening Balance',
      notes: [],
      items: [],
      credit: supplier.openingDue < 0 ? -supplier.openingDue : 0,
      debit: supplier.openingDue > 0 ? supplier.openingDue : 0,
    });
  }

  ev.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());

  let owed = 0;
  return ev.map((e) => {
    owed = round2(owed + e.credit - e.debit);
    return {
      date: e.date,
      docNo: e.docNo,
      type: e.type,
      account: e.account,
      notes: e.notes,
      items: e.items,
      credit: e.credit,
      debit: e.debit,
      owed,
    };
  });
}
