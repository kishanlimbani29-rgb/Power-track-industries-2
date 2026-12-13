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

const toDateKey = (dateStr?: string, fallbackIso?: string): string => {
  const raw = (dateStr || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const fb = (fallbackIso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(fb)) return fb.slice(0, 10);
  return '';
};

const fmtShortDate = (iso?: string): string => {
  if (!iso) return '';
  const raw = String(iso).trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return `${raw.slice(8, 10)}-${raw.slice(5, 7)}-${raw.slice(2, 4)}`;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
};

const fmtCompactMoney = (n: number): string => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};

const saleBillLabel = (sale: Sale): string => {
  for (const part of String(sale.notes || '').split(' • ')) {
    const p = part.trim();
    if (p.startsWith('Memo / Bill No:')) {
      const no = p.slice('Memo / Bill No:'.length).trim();
      if (no) return `Bill #${no}`;
    }
  }
  return sale.invoiceNumber ? `Bill ${sale.invoiceNumber}` : 'Bill';
};

function isRecordAfterPayment(
  recDateRaw: string | undefined,
  recCreatedIso: string | undefined,
  recEditedIso: string | undefined,
  payDateKey: string,
  payRecordedMs: number
): boolean {
  const recDateKey = toDateKey(recDateRaw, recCreatedIso);
  if (recDateKey && payDateKey) {
    if (recDateKey < payDateKey) return false;
    if (recDateKey > payDateKey) return true;
    const recMs = Math.max(toIsoMs(recCreatedIso), toIsoMs(recEditedIso));
    return payRecordedMs > 0 && recMs > payRecordedMs + 1000;
  }
  const recMs = Math.max(toIsoMs(recCreatedIso || recDateRaw), toIsoMs(recEditedIso));
  return payRecordedMs > 0 && recMs > payRecordedMs + 1000;
}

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
 * its total amount edited without breaking bills changed or settled by records dated after it.
 */
export function checkCustomerGroupAmountEditable(params: {
  salePayments: { sale: Sale; payment: PaymentEntry }[];
  advances?: CustomerAdvance[];
  salesReturns?: SalesReturn[];
}): CustomerGroupEditableResult {
  const { salePayments, salesReturns = [] } = params;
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
    const bill = saleBillLabel(sale);
    if (sale.status === 'cancelled') {
      return { editable: false, reason: `${bill} is cancelled.` };
    }

    const payDateKey = toDateKey(payment.date, payment.recordedAt);
    const payRecordedMs = toIsoMs(payment.recordedAt);
    const latestPayActivityMs = Math.max(payRecordedMs, toIsoMs(payment.editedAt));
    const groupIds = groupPayIdsBySale.get(sale.id)!;

    const paidByEntries = round2((sale.payments || []).reduce((a, p) => a + (p.amount || 0), 0));
    const effectivePaid = Math.max(sale.amountPaid || 0, paidByEntries);
    const netTotal = round2((sale.grandTotal || 0) - (sale.returnsTotal || 0));
    const netPaid = round2(effectivePaid - (sale.refundedTotal || 0));
    const currentBalance = round2(netTotal - netPaid);
    const stillUnpaidOrPartlyPaid = currentBalance > 0.009;

    const groupPayOnSale = round2(
      (sale.payments || [])
        .filter((p) => groupIds.has(p.id))
        .reduce((a, p) => a + (p.amount || 0), 0)
    );
    const otherPaid = round2(effectivePaid - groupPayOnSale);
    const strippedBalance = round2(netTotal - (otherPaid - (sale.refundedTotal || 0)));

    // 1. Sales return on this bill dated AFTER this payment
    const returnsForSale = salesReturns.filter((r) => r.saleId === sale.id);
    const laterReturns = returnsForSale.filter((ret) =>
      isRecordAfterPayment(ret.date, ret.createdAt, ret.updatedAt, payDateKey, payRecordedMs)
    );
    if (laterReturns.length > 0) {
      const ret = laterReturns[0];
      const retTag = ret.returnNo?.trim()
        ? `return #${ret.returnNo.trim()}`
        : ret.returnNumber
        ? `return ${ret.returnNumber}`
        : 'return';
      const d = fmtShortDate(ret.date || ret.createdAt);
      return {
        editable: false,
        reason: `${bill} has ${retTag}${d ? ` (${d})` : ''} after this payment.`,
      };
    }

    // 2. Refund on this bill dated AFTER this payment
    const laterRefunds = (sale.refunds || []).filter((rf) =>
      isRecordAfterPayment(rf.date, rf.recordedAt, rf.editedAt, payDateKey, payRecordedMs)
    );
    if (laterRefunds.length > 0) {
      const rf = laterRefunds[0];
      const d = fmtShortDate(rf.date || rf.recordedAt);
      return {
        editable: false,
        reason: `${bill} has ${fmtCompactMoney(rf.amount)} refund${d ? ` (${d})` : ''} after this payment.`,
      };
    }

    // 3. Another payment dated AFTER this payment when bill is settled (not unpaid/partly paid)
    const laterPayments = (sale.payments || []).filter(
      (op) =>
        !groupIds.has(op.id) &&
        isRecordAfterPayment(op.date, op.recordedAt, op.editedAt, payDateKey, payRecordedMs)
    );
    if (laterPayments.length > 0 && !stillUnpaidOrPartlyPaid) {
      const op = laterPayments[laterPayments.length - 1];
      const d = fmtShortDate(op.date || op.recordedAt);
      return {
        editable: false,
        reason: `${bill} settled by ${fmtCompactMoney(op.amount)} payment${d ? ` (${d})` : ''} after this payment.`,
      };
    }

    // 4. Other records/returns already over-cover the bill without this payment
    if (strippedBalance < -0.009) {
      if ((sale.refundedTotal || 0) > 0.009 && (sale.refunds || []).length > 0) {
        const rf = sale.refunds![sale.refunds!.length - 1];
        const d = fmtShortDate(rf.date || rf.recordedAt);
        return {
          editable: false,
          reason: `${bill} has ${fmtCompactMoney(rf.amount)} refund${d ? ` (${d})` : ''} over-covering it.`,
        };
      }
      if ((sale.returnsTotal || 0) > 0.009) {
        return {
          editable: false,
          reason: `${bill} returns (${fmtCompactMoney(sale.returnsTotal || 0)}) leave no balance to edit.`,
        };
      }
      return {
        editable: false,
        reason: `${bill} is already settled by other records.`,
      };
    }

    // 5. Direct bill edit after this payment (exclude timestamps explained by payments/returns/refunds/delivery)
    //    and do not block if the bill is still unpaid/partly paid and can take a new amount.
    const knownTimes: number[] = [latestPayActivityMs];
    for (const op of sale.payments || []) {
      knownTimes.push(toIsoMs(op.recordedAt), toIsoMs(op.editedAt));
    }
    for (const rf of sale.refunds || []) {
      knownTimes.push(toIsoMs(rf.recordedAt), toIsoMs(rf.editedAt));
    }
    for (const ret of returnsForSale) {
      knownTimes.push(toIsoMs(ret.createdAt), toIsoMs(ret.updatedAt));
    }
    if (sale.dispatchedAt) knownTimes.push(toIsoMs(sale.dispatchedAt));
    if (sale.deliveredAt) knownTimes.push(toIsoMs(sale.deliveredAt));

    const latestKnownMs = Math.max(0, ...knownTimes);
    const saleUpdatedMs = toIsoMs(sale.updatedAt);
    if (!stillUnpaidOrPartlyPaid && latestKnownMs > 0 && saleUpdatedMs > latestKnownMs + 2000) {
      const d = fmtShortDate(sale.updatedAt);
      return {
        editable: false,
        reason: `${bill} was edited${d ? ` (${d})` : ''} after this payment.`,
      };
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
      forOpening?: boolean;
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
  advanceOps: ReallocAdvanceOp[];
}

/**
 * Pure planner for editing a customer payment group (amount, date, mode, note).
 * When the total amount changes, removes the group's old bill payments and advance(s),
 * then re-allocates the new total: remaining opening balance first, then oldest-unpaid-bill-first,
 * and puts any remainder into regular advance.
 */
export function planCustomerGroupReallocation(params: {
  oldSalePaymentRefs: { saleId: string; paymentId: string }[];
  oldAdvance?: CustomerAdvance | null;
  oldAdvances?: CustomerAdvance[];
  openingDueRemaining?: number;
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
    oldAdvances,
    openingDueRemaining = 0,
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

  const oldAdvs: CustomerAdvance[] =
    oldAdvances && oldAdvances.length > 0
      ? oldAdvances
      : oldAdvance
      ? [oldAdvance]
      : [];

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

  if (oldSalePayments.length === 0 && oldAdvs.length === 0) {
    throw new Error('Payment entry not found.');
  }

  const oldTotal = round2(
    oldSalePayments.reduce((a, x) => a + (x.payment.amount || 0), 0) +
      oldAdvs.reduce((a, x) => a + (x.amount || 0), 0)
  );
  const amountChanged = Math.abs(nextTotal - oldTotal) > 0.009;

  const baseGroupId =
    params.preferredGroupId ||
    oldSalePayments.find((x) => x.payment.groupId)?.payment.groupId ||
    oldAdvs.find((a) => a.groupId)?.groupId ||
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

    const advanceOps: ReallocAdvanceOp[] = oldAdvs.map((adv) => ({
      type: 'update',
      advanceId: adv.id,
      amount: round2(adv.amount || 0),
      remaining: adv.forOpening ? 0 : Math.max(0, round2(adv.remaining ?? adv.amount ?? 0)),
      ...(adv.forOpening ? { forOpening: true } : {}),
      mode,
      date: cleanDate,
      note: cleanNote,
      groupId: baseGroupId,
    }));

    return {
      oldTotal,
      nextTotal: oldTotal,
      amountChanged: false,
      groupId: baseGroupId,
      saleUpdates,
      advanceOp: advanceOps[0] ?? null,
      advanceOps,
    };
  }

  // Amount changed: ensure no bill in the group was modified after this payment
  const chk = checkCustomerGroupAmountEditable({
    salePayments: oldSalePayments,
    advances: oldAdvs,
    salesReturns,
  });
  if (!chk.editable) {
    throw new Error(chk.reason || BILL_CHANGED_BLOCK_MSG);
  }

  const primaryMeta = oldSalePayments[0]?.payment;
  const primaryOldAdv = oldAdvs[0];
  const recordedBy = primaryMeta?.recordedBy || primaryOldAdv?.createdBy || actorUid;
  const recordedByName = primaryMeta?.recordedByName || primaryOldAdv?.createdByName || actorName;
  const recordedAt = primaryMeta?.recordedAt || primaryOldAdv?.createdAt || now;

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

  // 2a: Remaining opening balance first
  const maxOpen = Math.max(0, round2(openingDueRemaining));
  const openingTake = maxOpen > 0.009 ? round2(Math.min(remaining, maxOpen)) : 0;
  if (openingTake > 0.009) {
    remaining = round2(remaining - openingTake);
  }

  // 2b: Oldest unpaid bills next
  const allocs: { saleId: string; take: number }[] = [];
  for (const s of candidates) {
    if (remaining <= 0.009) break;
    const bal = moneyPosition(s).balance;
    const take = round2(Math.min(remaining, bal));
    if (take <= 0.009) continue;
    allocs.push({ saleId: s.id, take });
    remaining = round2(remaining - take);
  }

  // 2c: Leftover becomes regular advance
  const advAmt = remaining > 0.009 ? remaining : 0;
  const partsAfter = (openingTake > 0.009 ? 1 : 0) + allocs.length + (advAmt > 0.009 ? 1 : 0);
  const effectiveGroupId = baseGroupId || (partsAfter > 1 ? generateId() : undefined);

  // Check if shrinking/deleting regular advance conflicts with existing advance uses
  const oldOpeningAdv = oldAdvs.find((a) => a.forOpening);
  const oldRegularAdv = oldAdvs.find((a) => !a.forOpening);
  const usedTotal = round2(
    oldAdvs.reduce(
      (a, x) => a + (x.uses || []).reduce((s, u) => s + (u.amount || 0), 0),
      0
    )
  );
  if (usedTotal > 0.009 && advAmt < usedTotal - 0.009) {
    const cleanMoney = (n: number) => formatINR(round2(n), round2(n) % 1 !== 0);
    const invs = Array.from(
      new Set(
        oldAdvs.flatMap((x) => (x.uses || []).map((u) => u.invoiceNumber).filter(Boolean))
      )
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

  const advanceOps: ReallocAdvanceOp[] = [];
  const handledAdvIds = new Set<string>();

  if (oldOpeningAdv) {
    handledAdvIds.add(oldOpeningAdv.id);
    if (openingTake > 0.009) {
      advanceOps.push({
        type: 'update',
        advanceId: oldOpeningAdv.id,
        amount: openingTake,
        remaining: 0,
        forOpening: true,
        mode,
        date: cleanDate,
        note: cleanNote,
        groupId: effectiveGroupId,
      });
    } else {
      advanceOps.push({ type: 'delete', advanceId: oldOpeningAdv.id });
    }
  } else if (openingTake > 0.009) {
    advanceOps.push({
      type: 'create',
      advance: stripUndefined({
        id: generateId(),
        partyKey: customer.key,
        partyName: customer.name.trim() || 'Customer',
        partyPhone: customer.phone?.trim() || undefined,
        amount: openingTake,
        remaining: 0,
        forOpening: true,
        mode,
        date: cleanDate,
        note: cleanNote,
        uses: [],
        groupId: effectiveGroupId,
        createdAt: now,
        createdBy: actorUid,
        createdByName: actorName,
      }),
    });
  }

  if (oldRegularAdv) {
    handledAdvIds.add(oldRegularAdv.id);
    if (advAmt > 0.009) {
      advanceOps.push({
        type: 'update',
        advanceId: oldRegularAdv.id,
        amount: advAmt,
        remaining: Math.max(0, round2(advAmt - usedTotal)),
        mode,
        date: cleanDate,
        note: cleanNote,
        groupId: effectiveGroupId,
      });
    } else {
      advanceOps.push({ type: 'delete', advanceId: oldRegularAdv.id });
    }
  } else if (advAmt > 0.009) {
    advanceOps.push({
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
    });
  }

  for (const extra of oldAdvs) {
    if (!handledAdvIds.has(extra.id)) {
      advanceOps.push({ type: 'delete', advanceId: extra.id });
    }
  }

  return {
    oldTotal,
    nextTotal,
    amountChanged: true,
    groupId: effectiveGroupId,
    saleUpdates,
    advanceOp: advanceOps[0] ?? null,
    advanceOps,
  };
}
