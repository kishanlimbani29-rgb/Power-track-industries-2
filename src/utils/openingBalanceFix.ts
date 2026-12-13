import { collection, doc, Firestore, writeBatch } from 'firebase/firestore';
import { CustomerAdvance, Sale, SalesReturn } from '../types/inventory';
import { buildCustomerAccounts, SavedCustomer } from '../components/trade/customerKhata';
import { newId, round2 } from './tradeMath';

export interface CustomerOpeningFixSummary {
  customerKey: string;
  savedCustomerId?: string;
  customerName: string;
  openingDue: number;
  openingRemainingBefore: number;
  openingRemainingAfter: number;
  movedAmount: number;
  advanceIds: string[];
}

export interface OpeningFixUpdate {
  advanceId: string;
  amount: number;
  remaining: number;
  forOpening: boolean;
}

export interface OpeningBalanceFixPlan {
  customers: CustomerOpeningFixSummary[];
  updates: OpeningFixUpdate[];
  creates: CustomerAdvance[];
  totalMoved: number;
}

const stripUndefined = <T extends Record<string, any>>(obj: T): T => {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
};

const toMs = (iso?: string): number => {
  if (!iso) return 0;
  const raw = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso;
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? t : 0;
};

/**
 * Pure one-time migration planner:
 * Finds customers who have remaining opening balance (> 0) AND unused advances (uses.length === 0),
 * and plans moving those unused advances onto their opening balance (forOpening: true, remaining: 0)
 * up to their remaining opening balance. Never touches advances already applied to bills.
 */
export function planOpeningBalanceAdvanceFixes(params: {
  sales: Sale[];
  salesReturns: SalesReturn[];
  customerAdvances: CustomerAdvance[];
  savedCustomers: SavedCustomer[];
  generateId?: () => string;
}): OpeningBalanceFixPlan {
  const {
    sales,
    salesReturns,
    customerAdvances,
    savedCustomers,
    generateId = newId,
  } = params;

  const accounts = buildCustomerAccounts(sales, salesReturns, customerAdvances, savedCustomers)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name));

  const customers: CustomerOpeningFixSummary[] = [];
  const updates: OpeningFixUpdate[] = [];
  const creates: CustomerAdvance[] = [];
  let totalMoved = 0;

  for (const acc of accounts) {
    if (!(acc.openingDue > 0.009) || !(acc.openingRemaining > 0.009)) continue;

    const unusedAdvs = acc.advances
      .filter(
        (adv) =>
          !adv.forOpening &&
          (adv.uses || []).length === 0 &&
          (adv.remaining || 0) > 0.009
      )
      .sort((a, b) => toMs(a.date || a.createdAt) - toMs(b.date || b.createdAt));

    if (unusedAdvs.length === 0) continue;

    let openingLeft = acc.openingRemaining;
    let customerMoved = 0;
    const touchedAdvIds: string[] = [];

    for (const adv of unusedAdvs) {
      if (openingLeft <= 0.009) break;
      const advRem = round2(adv.remaining || 0);
      const advAmt = round2(adv.amount || 0);
      const take = round2(Math.min(openingLeft, advRem));
      if (take <= 0.009) continue;

      touchedAdvIds.push(adv.id);
      if (Math.abs(take - advRem) <= 0.009 && Math.abs(advRem - advAmt) <= 0.009) {
        updates.push({
          advanceId: adv.id,
          amount: advAmt,
          remaining: 0,
          forOpening: true,
        });
      } else {
        updates.push({
          advanceId: adv.id,
          amount: round2(Math.max(0, advAmt - take)),
          remaining: round2(Math.max(0, advRem - take)),
          forOpening: false,
        });
        creates.push(
          stripUndefined({
            id: generateId(),
            partyKey: adv.partyKey,
            partyName: adv.partyName,
            partyPhone: adv.partyPhone || undefined,
            amount: take,
            remaining: 0,
            forOpening: true,
            mode: adv.mode,
            date: adv.date,
            note: adv.note || undefined,
            uses: [],
            groupId: adv.groupId || undefined,
            createdAt: adv.createdAt,
            createdBy: adv.createdBy,
            createdByName: adv.createdByName || undefined,
          })
        );
      }

      customerMoved = round2(customerMoved + take);
      openingLeft = round2(Math.max(0, openingLeft - take));
    }

    if (customerMoved > 0.009) {
      totalMoved = round2(totalMoved + customerMoved);
      customers.push({
        customerKey: acc.key,
        savedCustomerId: acc.savedCustomerId,
        customerName: acc.name,
        openingDue: acc.openingDue,
        openingRemainingBefore: acc.openingRemaining,
        openingRemainingAfter: openingLeft,
        movedAmount: customerMoved,
        advanceIds: touchedAdvIds,
      });
    }
  }

  return { customers, updates, creates, totalMoved };
}

/**
 * Commits a previously reviewed OpeningBalanceFixPlan to Firestore in batches.
 * Should only be called after explicit user confirmation.
 */
export async function applyOpeningBalanceAdvanceFixes(
  db: Firestore,
  plan: OpeningBalanceFixPlan
): Promise<void> {
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  for (const u of plan.updates) {
    ops.push((batch) => {
      batch.update(doc(db, 'customer_advances', u.advanceId), {
        amount: u.amount,
        remaining: u.remaining,
        ...(u.forOpening ? { forOpening: true } : {}),
      });
    });
  }

  for (const c of plan.creates) {
    ops.push((batch) => {
      const ref = c.id
        ? doc(db, 'customer_advances', c.id)
        : doc(collection(db, 'customer_advances'));
      batch.set(ref, stripUndefined({ ...c, id: ref.id }));
    });
  }

  const CHUNK = 400;
  for (let i = 0; i < ops.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const apply of ops.slice(i, i + CHUNK)) {
      apply(batch);
    }
    await batch.commit();
  }
}
