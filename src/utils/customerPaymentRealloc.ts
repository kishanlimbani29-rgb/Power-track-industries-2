import { CustomerAdvance, PaymentEntry, PaymentMode, Sale, SalesReturn } from '../types/inventory';
import { formatINR, moneyPosition, newId, round2 } from './tradeMath';

export const BILL_CHANGED_BLOCK_MSG =
  "Amount can't be changed because the bill changed after this payment.";

const toIsoMs = (iso?: string): number => {
  if (!iso) return 0;
  const raw = String(iso).trim();
  if (!raw) return 0;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00` : raw;
  const t = new Date(parsed).getTime();
  return Number.isFinite(t) ? t : 0;
};

const stripUndefined = <T extends Record<string, any>>(obj: T): T => {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
};

export interface CustomerGroupEditableResult {
  editable: boolean;
  reason?: string;
}

/**
 * Checks whether a customer payment (1 bill or multi-part bill(s)+advance) can still have
 * its total amount edited without breaking bills that changed after the payment was recorded.
 */
export function checkCustomerGroupAmountEditable(params: {
  salePayments: { sale: Sale; payment: PaymentEntry }[];
  advances?: CustomerAdvance[];
  salesReturns?: SalesReturn[];
}): CustomerGroupEditableResult {
  const { salePayments, advances = [], salesReturns = [] } = params;
  if (salePayments.length === 0) return { editable: true };

  const groupPayIdsBySale = new Map<string, Set<string>>();
  for (const { sale, payment } of salePayments) {
    let set = groupPayIdsBySale.get(sale.id);
    if (!set) {
      set = new Set<string>();
      groupPayIdsBySale.set(sale.id, set);
    }
    set.add(payment.id);
  }

  for (const { sale, payment } of salePayments) {
    if (sale.status === 'cancelled') {
      return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
    }

    const payMs = toIsoMs(payment.recordedAt || payment.date);
    const latestPayActivityMs = Math.max(payMs, toIsoMs(payment.editedAt));
    const groupIds = groupPayIdsBySale.get(sale.id)!;

    // 1. Another payment recorded/edited on this bill after this payment
    for (const op of sale.payments || []) {
      if (groupIds.has(op.id)) continue;
      const opMs = Math.max(toIsoMs(op.recordedAt || op.date), toIsoMs(op.editedAt));
      if (payMs > 0 && opMs > payMs + 1000) {
        return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
      }
    }

    // 2. Refund recorded on this bill after this payment (or bill left over-refunded)
    for (const rf of sale.refunds || []) {
      const rfMs = Math.max(toIsoMs(rf.recordedAt || rf.date), toIsoMs(rf.editedAt));
      if (payMs > 0 && rfMs > payMs + 1000) {
        return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
      }
    }
    const pos = moneyPosition(sale);
    if ((sale.refundedTotal || 0) > 0.009 && pos.balance < -0.009) {
      return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
    }

    // 3. Sales return against this bill after this payment
    const returnsForSale = salesReturns.filter((r) => r.saleId === sale.id);
    for (const ret of returnsForSale) {
      const retMs = Math.max(toIsoMs(ret.createdAt || ret.date), toIsoMs(ret.updatedAt));
      if (payMs > 0 && retMs > payMs + 1000) {
        return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
      }
    }
    if ((sale.returnsTotal || 0) > 0.009) {
      if (pos.balance < -0.009) {
        return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
      }
      if (returnsForSale.length === 0 && toIsoMs(sale.updatedAt) > latestPayActivityMs + 1000) {
        return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
      }
    }

    // 4. Bill edited after this payment (grandTotal/lines changed -> sale.updatedAt > latestPayActivityMs)
    const saleUpdatedMs = toIsoMs(sale.updatedAt);
    if (latestPayActivityMs > 0 && saleUpdatedMs > latestPayActivityMs + 1000) {
      return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
    }

    // 5. Advance in the group implies every bill in this group was cleared at payment time;
    // if a bill now has unpaid balance, the bill increased after payment.
    if (advances.length > 0) {
      const paidByEntries = round2((sale.payments || []).reduce((a, p) => a + (p.amount || 0), 0));
      const effectivePaid = Math.max(sale.amountPaid || 0, paidByEntries);
      const effectiveBal = round2(
        (sale.grandTotal || 0) - (sale.returnsTotal || 0) - (effectivePaid - (sale.refundedTotal || 0))
      );
      if (effectiveBal > 0.009) {
        return { editable: false, reason: BILL_CHANGED_BLOCK_MSG };
      }
    }
  }

  return { editable: true };
}

export interface ReallocSaleUpdate {
  saleId: string;
  payments: PaymentEntry[];
  amountPaid: number;
  paymentStatus: Sale['paymentStatus'];
  updatedAt: string;
}

export type ReallocAdvanceOp =
  | { type: 'create'; advance: CustomerAdvance }
  | {
      type: 'update';
      advanceId: string;
      amount: number;
      remaining: number;
      mode: PaymentMode;
      date: string;
      note?: string;
      groupId?: string;
    }
  | { type: 'delete'; advanceId: string };

export interface CustomerGroupReallocPlan {
  oldTotal: number;
  nextTotal: number;
  amountChanged: boolean;
  groupId?: string;
  saleUpdates: ReallocSaleUpdate[];
  advanceOp: ReallocAdvanceOp | null;
}

/**
 * Pure planner for editing a customer payment group (amount, date, mode, note).
 * When the total amount changes, removes the group's old bill payments and advance,
 * then re-allocates the new total oldest-unpaid-bill-first and puts any remainder into advance.
 */
export function planCustomerGroupReallocation(params: {
  oldSalePaymentRefs: { saleId: string; paymentId: string }[];
  oldAdvance: CustomerAdvance | null;
  salesById: Map<string, Sale>;
  salesReturns?: SalesReturn[];
  customer: { key: string; name: string; phone?: string };
  newAmount: number;
  date: string;
  mode: PaymentMode;
  note?: string;
  preferredGroupId?: string;
  actorUid: string;
  actorName: string;
  now: string;
  generateId?: () => string;
}): CustomerGroupReallocPlan {
  const {
    oldSalePaymentRefs,
    oldAdvance,
    salesById,
    salesReturns = [],
    customer,
    date,
    mode,
    actorUid,
    actorName,
    now,
    generateId = newId,
  } = params;

  const cleanDate = (date || '').trim() || now.slice(0, 10);
  const cleanNote = params.note?.trim() || undefined;
  const nextTotal = round2(params.newAmount);
  if (!(nextTotal > 0)) {
    throw new Error('Enter an amount more than 0.');
  }

  const oldSalePayments: { sale: Sale; payment: PaymentEntry }[] = [];
  const oldPayIdsBySale = new Map<string, Set<string>>();
  const oldPayObjBySale = new Map<string, PaymentEntry>();

  for (const ref of oldSalePaymentRefs) {
    const sale = salesById.get(ref.saleId);
    if (!sale) throw new Error('Bill not found for this payment.');
    const payment = (sale.payments || []).find((p) => p.id === ref.paymentId);
    if (!payment) throw new Error('Payment entry not found on bill.');
    oldSalePayments.push({ sale, payment });
    let set = oldPayIdsBySale.get(sale.id);
    if (!set) {
      set = new Set<string>();
      oldPayIdsBySale.set(sale.id, set);
    }
    set.add(payment.id);
    if (!oldPayObjBySale.has(sale.id)) oldPayObjBySale.set(sale.id, payment);
  }

  if (oldSalePayments.length === 0 && !oldAdvance) {
    throw new Error('Payment entry not found.');
  }

  const oldTotal = round2(
    oldSalePayments.reduce((a, x) => a + (x.payment.amount || 0), 0) + (oldAdvance?.amount || 0)
  );
  const amountChanged = Math.abs(nextTotal - oldTotal) > 0.009;

  const baseGroupId =
    params.preferredGroupId ||
    oldSalePayments.find((x) => x.payment.groupId)?.payment.groupId ||
    oldAdvance?.groupId ||
    undefined;

  // Date / mode / note edit only: preserve bill allocations and amounts cleanly
  if (!amountChanged) {
    const saleUpdates: ReallocSaleUpdate[] = [];
    for (const [saleId, ids] of oldPayIdsBySale.entries()) {
      const sale = salesById.get(saleId)!;
      const nextPayments = (sale.payments || []).map((p) =>
        ids.has(p.id)
          ? stripUndefined({
              ...p,
              date: cleanDate,
              mode,
              note: cleanNote,
              editedAt: now,
            })
          : p
      );
      const nextAmountPaid = round2(nextPayments.reduce((a, p) => a + (p.amount || 0), 0));
      saleUpdates.push({
        saleId,
        payments: nextPayments,
        amountPaid: nextAmountPaid,
        paymentStatus: moneyPosition({ ...sale, amountPaid: nextAmountPaid }).status,
        updatedAt: now,
      });
    }

    const advanceOp: ReallocAdvanceOp | null = oldAdvance
      ? {
          type: 'update',
          advanceId: oldAdvance.id,
          amount: round2(oldAdvance.amount || 0),
          remaining: Math.max(0, round2(oldAdvance.remaining ?? oldAdvance.amount ?? 0)),
          mode,
          date: cleanDate,
          note: cleanNote,
          groupId: baseGroupId,
        }
      : null;

    return {
      oldTotal,
      nextTotal: oldTotal,
      amountChanged: false,
      groupId: baseGroupId,
      saleUpdates,
      advanceOp,
    };
  }

  // Amount changed: ensure no bill in the group was modified after this payment
  const chk = checkCustomerGroupAmountEditable({
    salePayments: oldSalePayments,
    advances: oldAdvance ? [oldAdvance] : [],
    salesReturns,
  });
  if (!chk.editable) {
    throw new Error(chk.reason || BILL_CHANGED_BLOCK_MSG);
  }

  const primaryMeta = oldSalePayments[0]?.payment;
  const recordedBy = primaryMeta?.recordedBy || oldAdvance?.createdBy || actorUid;
  const recordedByName = primaryMeta?.recordedByName || oldAdvance?.createdByName || actorName;
  const recordedAt = primaryMeta?.recordedAt || oldAdvance?.createdAt || now;

  // Step 1: Strip old group payments from all touched sales
  const workingSales = new Map<string, Sale>();
  salesById.forEach((sale, id) => {
    const ids = oldPayIdsBySale.get(id);
    if (!ids) {
      workingSales.set(id, { ...sale, payments: [...(sale.payments || [])] });
      return;
    }
    const stripped = (sale.payments || []).filter((p) => !ids.has(p.id));
    const strippedPaid = round2(stripped.reduce((a, p) => a + (p.amount || 0), 0));
    workingSales.set(id, {
      ...sale,
      payments: stripped,
      amountPaid: strippedPaid,
      paymentStatus: moneyPosition({ ...sale, amountPaid: strippedPaid }).status,
    });
  });

  // Step 2: Sort active candidate bills oldest-first
  const candidates = Array.from(workingSales.values())
    .filter((s) => s.status !== 'cancelled' && moneyPosition(s).balance > 0.009)
    .sort((a, b) => {
      const diff = toIsoMs(a.createdAt) - toIsoMs(b.createdAt);
      if (diff !== 0) return diff;
      return (a.invoiceNumber || a.id).localeCompare(b.invoiceNumber || b.id);
    });

  let remaining = nextTotal;
  const allocs: { saleId: string; take: number }[] = [];
  for (const s of candidates) {
    if (remaining <= 0.009) break;
    const bal = moneyPosition(s).balance;
    const take = round2(Math.min(remaining, bal));
    if (take <= 0.009) continue;
    allocs.push({ saleId: s.id, take });
    remaining = round2(remaining - take);
  }

  const advAmt = remaining > 0.009 ? remaining : 0;
  const partsAfter = allocs.length + (advAmt > 0 ? 1 : 0);
  const effectiveGroupId = baseGroupId || (partsAfter > 1 ? generateId() : undefined);

  // Check if shrinking/deleting advance conflicts with existing advance uses
  const usedTotal = oldAdvance
    ? round2((oldAdvance.uses || []).reduce((a, u) => a + (u.amount || 0), 0))
    : 0;
  if (usedTotal > 0.009 && advAmt < usedTotal - 0.009) {
    const cleanMoney = (n: number) => formatINR(round2(n), round2(n) % 1 !== 0);
    const invs = Array.from(
      new Set((oldAdvance?.uses || []).map((u) => u.invoiceNumber).filter(Boolean))
    ).join(', ');
    throw new Error(`${cleanMoney(usedTotal)} already used on ${invs || 'invoices'}`);
  }

  // Step 3: Write new payments onto working sales
  const touchedIds = new Set<string>(oldPayIdsBySale.keys());
  for (const { saleId, take } of allocs) {
    const ws = workingSales.get(saleId)!;
    const prevPay = oldPayObjBySale.get(saleId);
    const entry: PaymentEntry = stripUndefined({
      id: prevPay?.id || generateId(),
      amount: take,
      date: cleanDate,
      mode,
      note: cleanNote,
      groupId: effectiveGroupId,
      recordedBy,
      recordedByName,
      recordedAt,
      editedAt: now,
    });
    ws.payments = [...(ws.payments || []), entry];
    ws.amountPaid = round2((ws.amountPaid || 0) + take);
    ws.paymentStatus = moneyPosition(ws).status;
    touchedIds.add(saleId);
  }

  const saleUpdates: ReallocSaleUpdate[] = [];
  touchedIds.forEach((saleId) => {
    const ws = workingSales.get(saleId)!;
    saleUpdates.push({
      saleId,
      payments: ws.payments,
      amountPaid: ws.amountPaid,
      paymentStatus: ws.paymentStatus,
      updatedAt: now,
    });
  });

  let advanceOp: ReallocAdvanceOp | null = null;
  if (oldAdvance && advAmt > 0) {
    advanceOp = {
      type: 'update',
      advanceId: oldAdvance.id,
      amount: advAmt,
      remaining: Math.max(0, round2(advAmt - usedTotal)),
      mode,
      date: cleanDate,
      note: cleanNote,
      groupId: effectiveGroupId,
    };
  } else if (oldAdvance && advAmt === 0) {
    advanceOp = { type: 'delete', advanceId: oldAdvance.id };
  } else if (!oldAdvance && advAmt > 0) {
    advanceOp = {
      type: 'create',
      advance: stripUndefined({
        id: generateId(),
        partyKey: customer.key,
        partyName: customer.name.trim() || 'Customer',
        partyPhone: customer.phone?.trim() || undefined,
        amount: advAmt,
        remaining: advAmt,
        mode,
        date: cleanDate,
        note: cleanNote,
        uses: [],
        groupId: effectiveGroupId,
        createdAt: now,
        createdBy: actorUid,
        createdByName: actorName,
      }),
    };
  }

  return {
    oldTotal,
    nextTotal,
    amountChanged: true,
    groupId: effectiveGroupId,
    saleUpdates,
    advanceOp,
  };
}
