// Finds the payment record(s) behind a Cash & Bank entry (customer, supplier, staff, driver),
// and applies edits or deletions back to the original record(s).

import { deleteDoc, doc, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/AuthContext';
import { useTrade } from '../../context/TradeContext';
import type { CashEntry, DriverPayment } from '../../types/inventory';
import { canChangeEntry } from '../../utils/changeWindow';
import { findLinkedPayment, LinkedPayment, StaffLinkedEntry } from './paymentLinkMatch';

export type { LinkedPayment, StaffLinkedEntry } from './paymentLinkMatch';

const r2 = (n: number) => Math.round(n * 100) / 100;

export function usePaymentLinks(extra?: {
  staffEntries?: StaffLinkedEntry[];
  driverPayments?: DriverPayment[];
}) {
  const trade = useTrade();
  const { permissions, realUserUid, role } = useAuth();

  const find = (entry: CashEntry): LinkedPayment | null =>
    findLinkedPayment(entry, {
      sales: trade.sales,
      customerAdvances: trade.customerAdvances,
      purchases: trade.purchases,
      staffEntries: extra?.staffEntries,
      driverPayments: extra?.driverPayments,
    });

  /** Change the payment records to match an edited entry. Throws when locked or disallowed (the entry is then left alone). */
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
    if (link.kind === 'staff' && link.staffEntry) {
      if (!(permissions as any).canEditStaffEntries) {
        throw new Error('Your role is not allowed to edit staff payments.');
      }
      const se = link.staffEntry;
      const chk = canChangeEntry(
        {
          createdByUid: se.createdBy,
          createdByName: se.createdByName,
          createdAt: se.createdAt || se.date,
        },
        realUserUid,
        permissions,
        role
      );
      if (!chk.allowed) throw new Error(chk.reason || 'Locked: cannot edit this staff payment.');
      await updateDoc(doc(db, 'staff_entries', se.id), {
        date: change.date,
        ...(link.canChangeAmount ? { amount: r2(change.amount) } : {}),
        updatedAt: new Date().toISOString(),
      });
    }
    if (link.kind === 'driver' && link.driverPayment) {
      if (!permissions.canManageRides) {
        throw new Error('Your role is not allowed to edit driver payments.');
      }
      const dp = link.driverPayment;
      const nextAmt = link.canChangeAmount ? Math.round(change.amount) : dp.amount;
      if (link.canChangeAmount && Math.abs(change.amount - nextAmt) > 0.001) {
        throw new Error('Driver payments must be in whole rupees.');
      }
      if (!(nextAmt > 0)) throw new Error('Enter an amount more than ₹0.');
      await updateDoc(doc(db, 'driver_payments', dp.id), {
        date: change.date,
        month: change.date.slice(0, 7),
        amount: nextAmt,
      });
    }
  };

  /** Remove the payment records behind a deleted entry. Throws when locked or disallowed. */
  const applyDelete = async (link: LinkedPayment) => {
    for (const { sale, payment } of link.salePayments) await trade.deleteSalePayment(sale.id, payment.id);
    for (const adv of link.advances) await trade.deleteCustomerAdvance(adv.id);
    for (const { po, payment } of link.poPayments) await trade.deletePurchasePayment(po.id, payment.id);
    if (link.kind === 'staff' && link.staffEntry) {
      if (!(permissions as any).canDeleteStaffEntries) {
        throw new Error('Your role is not allowed to remove staff payments.');
      }
      const se = link.staffEntry;
      const chk = canChangeEntry(
        {
          createdByUid: se.createdBy,
          createdByName: se.createdByName,
          createdAt: se.createdAt || se.date,
        },
        realUserUid,
        permissions,
        role
      );
      if (!chk.allowed) throw new Error(chk.reason || 'Locked: cannot remove this staff payment.');
      await deleteDoc(doc(db, 'staff_entries', se.id));
    }
    if (link.kind === 'driver' && link.driverPayment) {
      if (!permissions.canManageRides) {
        throw new Error('Your role is not allowed to remove driver payments.');
      }
      await deleteDoc(doc(db, 'driver_payments', link.driverPayment.id));
    }
  };

  return { find, applyEdit, applyDelete };
}
