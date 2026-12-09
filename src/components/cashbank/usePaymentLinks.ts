// Finds the customer or supplier payment behind a Cash & Bank entry, and applies a change to it.
// Payments only know their Cash & Bank entry through the shared id (payment.groupId = entry.linkId),
// so older payments made before this link existed simply have no match and stay as they were.

import { useTrade } from '../../context/TradeContext';
import type { CashEntry, CustomerAdvance, PaymentEntry, Purchase, Sale } from '../../types/inventory';

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface LinkedPayment {
  kind: 'customer' | 'supplier';
  salePayments: { sale: Sale; payment: PaymentEntry }[];
  advances: CustomerAdvance[];
  poPayments: { po: Purchase; payment: PaymentEntry }[];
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

export function usePaymentLinks() {
  const trade = useTrade();

  const find = (entry: CashEntry): LinkedPayment | null => {
    if (entry.source !== 'payment' || !entry.linkId) return null;
    const id = entry.linkId;
    if (entry.linkType === 'customer_payment') {
      const salePayments: LinkedPayment['salePayments'] = [];
      for (const sale of trade.sales || []) {
        for (const payment of sale.payments || []) {
          if (payment.groupId === id && payment.mode !== 'advance') salePayments.push({ sale, payment });
        }
      }
      const advances = (trade.customerAdvances || []).filter((a) => a.groupId === id);
      const parts = salePayments.length + advances.length;
      if (parts === 0) return null;
      const covered = r2(salePayments.reduce((a, x) => a + x.payment.amount, 0) + advances.reduce((a, x) => a + x.amount, 0));
      const adds = Math.abs(covered - entry.amount) <= 0.009;
      return { kind: 'customer', salePayments, advances, poPayments: [], parts, covered, canChangeDate: true, canChangeAmount: parts === 1 && adds, canDelete: adds };
    }
    if (entry.linkType === 'supplier_payment') {
      const poPayments: LinkedPayment['poPayments'] = [];
      for (const po of trade.purchases || []) {
        for (const payment of po.payments || []) {
          if (payment.groupId === id) poPayments.push({ po, payment });
        }
      }
      const parts = poPayments.length;
      if (parts === 0) return null;
      const covered = r2(poPayments.reduce((a, x) => a + x.payment.amount, 0));
      const adds = Math.abs(covered - entry.amount) <= 0.009;
      return { kind: 'supplier', salePayments: [], advances: [], poPayments, parts, covered, canChangeDate: true, canChangeAmount: parts === 1 && adds, canDelete: adds };
    }
    return null;
  };

  /** Change the payment records to match an edited entry. Throws when a record cannot be changed (the entry is then left alone). */
  const applyEdit = async (link: LinkedPayment, change: { date: string; amount: number }) => {
    for (const { sale, payment } of link.salePayments) {
      await trade.editSalePayment(sale.id, payment.id, {
        amount: link.canChangeAmount ? change.amount : payment.amount,
        date: change.date,
        mode: payment.mode,
        note: payment.note,
      });
    }
    for (const adv of link.advances) {
      await trade.editCustomerAdvance(adv.id, {
        amount: link.canChangeAmount ? change.amount : adv.amount,
        date: change.date,
        mode: adv.mode,
        note: adv.note,
      });
    }
    for (const { po, payment } of link.poPayments) {
      await trade.editPurchasePayment(po.id, payment.id, {
        amount: link.canChangeAmount ? change.amount : payment.amount,
        date: change.date,
        mode: payment.mode,
        note: payment.note,
        groupId: payment.groupId,
      });
    }
  };

  /** Remove the payment records behind a deleted entry. */
  const applyDelete = async (link: LinkedPayment) => {
    for (const { sale, payment } of link.salePayments) await trade.deleteSalePayment(sale.id, payment.id);
    for (const adv of link.advances) await trade.deleteCustomerAdvance(adv.id);
    for (const { po, payment } of link.poPayments) await trade.deletePurchasePayment(po.id, payment.id);
  };

  return { find, applyEdit, applyDelete };
}
