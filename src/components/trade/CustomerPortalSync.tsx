// Keeps each customer's copy (customer_portal/{gmail}) up to date while staff use the app.
// Runs quietly for users who can change sales, payments or returns. Writes only when
// something actually changed for that customer.

import { useEffect, useRef, useState } from 'react';
import { collection, doc, getDocs, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/AuthContext';
import { useTrade } from '../../context/TradeContext';
import { CustomerAdvance, Sale, SalesReturn } from '../../types/inventory';
import { buildFromAll, clean, hashData, PORTAL_COLLECTION, PORTAL_VERSION, PortalDoc, updateFromLive } from './customerPortal';

/** Everything, read once: used when a copy has no data yet. */
export async function loadAllForPortal() {
  const [s, r, a] = await Promise.all([
    getDocs(collection(db, 'sales')),
    getDocs(collection(db, 'sales_returns')),
    getDocs(collection(db, 'customer_advances')),
  ]);
  return {
    sales: s.docs.map((d) => d.data() as Sale),
    returns: r.docs.map((d) => d.data() as SalesReturn),
    advances: a.docs.map((d) => d.data() as CustomerAdvance),
  };
}

export function CustomerPortalSync() {
  const { currentUser, profile, permissions } = useAuth();
  const trade = useTrade();
  const [portals, setPortals] = useState<PortalDoc[]>([]);
  const busy = useRef(false);
  const rerun = useRef(false);
  const rebuilt = useRef(new Set<string>());

  const p = permissions as unknown as Record<string, boolean>;
  const canWrite =
    Boolean(currentUser && profile && profile.status === 'active' && profile.role !== 'driver' && p.canViewSalesOption) &&
    Boolean(p.canCreateSales || p.canEditSales || p.canRecordPayments || p.canEditPayments || p.canDeletePayments || p.canCreateSalesReturn || p.canEditSalesReturn || p.canDeleteSalesReturn);

  useEffect(() => {
    if (!canWrite) {
      setPortals([]);
      return;
    }
    return onSnapshot(
      query(collection(db, PORTAL_COLLECTION), where('enabled', '==', true)),
      (snap) => setPortals(snap.docs.map((d) => d.data() as PortalDoc)),
      (e) => console.warn('Customer app copies: listener error', e?.message || e)
    );
  }, [canWrite]);

  useEffect(() => {
    if (!canWrite || portals.length === 0) return;
    const timer = setTimeout(async () => {
      if (busy.current) {
        rerun.current = true;
        return;
      }
      busy.current = true;
      try {
        const live = {
          sales: trade.sales,
          salesComplete: !trade.hasMoreSales,
          returns: trade.salesReturns,
          returnsComplete: trade.salesReturns.length < 300,
          advances: trade.customerAdvances,
          advancesComplete: trade.customerAdvances.length < 300,
          savedCustomers: trade.savedCustomers,
        };
        let all: Awaited<ReturnType<typeof loadAllForPortal>> | null = null;
        for (const pd of portals) {
          let next = null;
          if (!pd.data) {
            if (rebuilt.current.has(pd.email)) continue;
            rebuilt.current.add(pd.email);
            all = all || (await loadAllForPortal());
            next = buildFromAll(all.sales, all.returns, all.advances, trade.savedCustomers, pd.customerKey, pd.savedCustomerId);
          } else {
            next = updateFromLive(pd, live);
          }
          if (!next) continue;
          const hash = hashData(next.data);
          if (hash === pd.hash && pd.customerKey === next.account.key) continue;
          await setDoc(
            doc(db, PORTAL_COLLECTION, pd.email),
            clean({
              ...pd,
              v: PORTAL_VERSION,
              customerKey: next.account.key,
              savedCustomerId: next.account.savedCustomerId || pd.savedCustomerId || '',
              customerName: next.account.name,
              data: next.data,
              hash,
              updatedAt: new Date().toISOString(),
            })
          );
        }
      } catch (e: any) {
        console.warn('Customer app copies: update failed', e?.message || e);
      } finally {
        busy.current = false;
        if (rerun.current) {
          rerun.current = false;
          setPortals((x) => [...x]);
        }
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [canWrite, portals, trade.sales, trade.salesReturns, trade.customerAdvances, trade.savedCustomers, trade.hasMoreSales]);

  return null;
}
