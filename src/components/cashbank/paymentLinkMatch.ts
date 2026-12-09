import type { CashEntry, CustomerAdvance, DriverPayment, PaymentEntry, Purchase, Sale } from '../../types/inventory';

const r2 = (n: number) => Math.round(n * 100) / 100;

const normParty = (s?: string): string => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');

const toMs = (iso?: string): number => {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
};

export interface StaffLinkedEntry {
  id: string;
  staffId: string;
  kind: 'salary' | 'advance' | 'payment' | 'work';
  date: string;
  amount: number;
  mode?: string;
  note?: string;
  createdAt?: string;
  createdBy?: string;
  createdByName?: string;
}

export interface LinkedPayment {
  kind: 'customer' | 'supplier' | 'staff' | 'driver';
  salePayments: { sale: Sale; payment: PaymentEntry }[];
  advances: CustomerAdvance[];
  poPayments: { po: Purchase; payment: PaymentEntry }[];
  staffEntry?: StaffLinkedEntry;
  driverPayment?: DriverPayment;
  /** How many separate records the entry stands for */
  parts: number;
  /** Total of those records */
  covered: number;
  /** The date can always follow. */
  canChangeDate: boolean;
  /** The amount can follow only when there is one record and it adds up to the entry. */
  canChangeAmount: boolean;
  /** Deleting can follow only when the records add up to the entry. */
  canDelete: boolean;
}

export interface PaymentLinkSources {
  sales?: Sale[];
  customerAdvances?: CustomerAdvance[];
  purchases?: Purchase[];
  staffEntries?: StaffLinkedEntry[];
  driverPayments?: DriverPayment[];
}

function buildCustomerLink(
  entryAmount: number,
  salePayments: { sale: Sale; payment: PaymentEntry }[],
  advances: CustomerAdvance[]
): LinkedPayment | null {
  const parts = salePayments.length + advances.length;
  if (parts === 0) return null;
  const covered = r2(
    salePayments.reduce((a, x) => a + x.payment.amount, 0) + advances.reduce((a, x) => a + x.amount, 0)
  );
  const adds = Math.abs(covered - entryAmount) <= 0.009;
  return {
    kind: 'customer',
    salePayments,
    advances,
    poPayments: [],
    parts,
    covered,
    canChangeDate: true,
    canChangeAmount: parts === 1 && adds,
    canDelete: adds,
  };
}

function buildSupplierLink(
  entryAmount: number,
  poPayments: { po: Purchase; payment: PaymentEntry }[]
): LinkedPayment | null {
  const parts = poPayments.length;
  if (parts === 0) return null;
  const covered = r2(poPayments.reduce((a, x) => a + x.payment.amount, 0));
  const adds = Math.abs(covered - entryAmount) <= 0.009;
  return {
    kind: 'supplier',
    salePayments: [],
    advances: [],
    poPayments,
    parts,
    covered,
    canChangeDate: true,
    canChangeAmount: parts === 1 && adds,
    canDelete: adds,
  };
}

function findCustomerFallback(entry: CashEntry, sales: Sale[], customerAdvances: CustomerAdvance[]): LinkedPayment | null {
  const target = normParty(entry.title);
  if (!target) return null;
  const buckets = new Map<
    string,
    { salePayments: { sale: Sale; payment: PaymentEntry }[]; advances: CustomerAdvance[] }
  >();
  const ensure = (key: string) => {
    let b = buckets.get(key);
    if (!b) {
      b = { salePayments: [], advances: [] };
      buckets.set(key, b);
    }
    return b;
  };

  for (const sale of sales) {
    if (sale.status === 'cancelled') continue;
    if (normParty(sale.customer?.name) !== target) continue;
    for (const p of sale.payments || []) {
      if (p.mode === 'advance' || p.date !== entry.date) continue;
      let key: string;
      if (p.groupId) {
        key = `grp:${p.groupId}`;
      } else if ((p.note || '').includes('On-account payment')) {
        const recMs = toMs(p.recordedAt || '');
        key = `oa:${p.date}|${p.mode}|${p.note}|${p.recordedBy}|${Math.round(recMs / 120000)}`;
      } else {
        key = `sp:${sale.id}:${p.id}`;
      }
      ensure(key).salePayments.push({ sale, payment: p });
    }
  }

  for (const adv of customerAdvances) {
    if (normParty(adv.partyName) !== target || adv.date !== entry.date) continue;
    const key = adv.groupId ? `grp:${adv.groupId}` : `adv:${adv.id}`;
    ensure(key).advances.push(adv);
  }

  const matches: LinkedPayment[] = [];
  for (const b of buckets.values()) {
    const covered = r2(
      b.salePayments.reduce((a, x) => a + x.payment.amount, 0) + b.advances.reduce((a, x) => a + x.amount, 0)
    );
    if (Math.abs(covered - entry.amount) <= 0.009) {
      const built = buildCustomerLink(entry.amount, b.salePayments, b.advances);
      if (built) matches.push(built);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

function findSupplierFallback(entry: CashEntry, purchases: Purchase[]): LinkedPayment | null {
  const target = normParty(entry.title);
  if (!target) return null;
  const buckets = new Map<string, { po: Purchase; payment: PaymentEntry }[]>();

  for (const po of purchases) {
    if (po.status === 'cancelled') continue;
    if (normParty(po.supplier?.name) !== target) continue;
    for (const p of po.payments || []) {
      if (p.date !== entry.date) continue;
      const key = p.groupId ? `grp:${p.groupId}` : `pp:${po.id}:${p.id}`;
      const list = buckets.get(key) || [];
      list.push({ po, payment: p });
      buckets.set(key, list);
    }
  }

  const matches: LinkedPayment[] = [];
  for (const poPayments of buckets.values()) {
    const covered = r2(poPayments.reduce((a, x) => a + x.payment.amount, 0));
    if (Math.abs(covered - entry.amount) <= 0.009) {
      const built = buildSupplierLink(entry.amount, poPayments);
      if (built) matches.push(built);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

export function findLinkedPayment(entry: CashEntry, sources: PaymentLinkSources): LinkedPayment | null {
  if (entry.source !== 'payment') return null;
  const sales = sources.sales || [];
  const customerAdvances = sources.customerAdvances || [];
  const purchases = sources.purchases || [];
  const staffEntries = sources.staffEntries || [];
  const driverPayments = sources.driverPayments || [];
  const id = entry.linkId;

  if (entry.linkType === 'customer_payment') {
    if (id) {
      const salePayments: LinkedPayment['salePayments'] = [];
      for (const sale of sales) {
        for (const payment of sale.payments || []) {
          if (payment.groupId === id && payment.mode !== 'advance') salePayments.push({ sale, payment });
        }
      }
      const advances = customerAdvances.filter((a) => a.groupId === id);
      const byId = buildCustomerLink(entry.amount, salePayments, advances);
      if (byId) return byId;
    }
    return findCustomerFallback(entry, sales, customerAdvances);
  }

  if (entry.linkType === 'supplier_payment') {
    if (id) {
      const poPayments: LinkedPayment['poPayments'] = [];
      for (const po of purchases) {
        for (const payment of po.payments || []) {
          if (payment.groupId === id) poPayments.push({ po, payment });
        }
      }
      const byId = buildSupplierLink(entry.amount, poPayments);
      if (byId) return byId;
    }
    return findSupplierFallback(entry, purchases);
  }

  if (entry.linkType === 'staff_payment') {
    if (!id) return null;
    const se = staffEntries.find((s) => s.id === id && (s.kind === 'payment' || s.kind === 'advance'));
    if (!se) return null;
    const covered = r2(se.amount || 0);
    const adds = Math.abs(covered - entry.amount) <= 0.009;
    return {
      kind: 'staff',
      salePayments: [],
      advances: [],
      poPayments: [],
      staffEntry: se,
      parts: 1,
      covered,
      canChangeDate: true,
      canChangeAmount: adds,
      canDelete: adds,
    };
  }

  if (entry.linkType === 'driver_payment') {
    if (!id) return null;
    const dp = driverPayments.find((d) => d.id === id);
    if (!dp) return null;
    const covered = r2(dp.amount || 0);
    const adds = Math.abs(covered - entry.amount) <= 0.009;
    return {
      kind: 'driver',
      salePayments: [],
      advances: [],
      poPayments: [],
      driverPayment: dp,
      parts: 1,
      covered,
      canChangeDate: true,
      canChangeAmount: adds,
      canDelete: adds,
    };
  }

  // Older payment entries with no linkType: try unambiguous party+date+amount match
  if (!entry.linkType) {
    if (entry.kind === 'in') return findCustomerFallback(entry, sales, customerAdvances);
    if (entry.kind === 'out') return findSupplierFallback(entry, purchases);
  }

  return null;
}
