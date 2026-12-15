import { useEffect, useState } from 'react';
import {
  collection,
  doc,
  DocumentReference,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { Sale } from '../types/inventory';
import {
  billFinancialYear,
  parseBillNumber,
  parseSaleNotesMeta,
} from '../utils/billSeries';

let inFlightBackfill: Promise<void> | null = null;

async function runBillSeriesBackfill(actorUid: string): Promise<void> {
  const backfillRef = doc(db, 'bill_series', '_backfill');
  const backfillSnap = await getDoc(backfillRef);
  if (backfillSnap.exists() && backfillSnap.data()?.done === true) {
    return;
  }

  const [salesSnap, existingBillNumsSnap, existingSeriesSnap] = await Promise.all([
    getDocs(collection(db, 'sales')),
    getDocs(collection(db, 'bill_numbers')),
    getDocs(collection(db, 'bill_series')),
  ]);

  const takenIds = new Set<string>();
  existingBillNumsSnap.forEach((d) => takenIds.add(d.id));

  const existingHighest = new Map<string, number>();
  existingSeriesSnap.forEach((d) => {
    if (d.id === '_backfill') return;
    const h = Number(d.data()?.highest);
    if (Number.isFinite(h)) existingHighest.set(d.id, h);
  });

  const allSales: Sale[] = [];
  salesSnap.forEach((d) => {
    const data = d.data() as Sale;
    allSales.push({ ...data, id: data.id || d.id });
  });
  // Register the earliest bill first if two historical bills share a number
  allSales.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  const now = new Date().toISOString();
  const pendingWrites: Array<{ ref: DocumentReference; data: Record<string, any> }> = [];
  const nextHighestByFy = new Map<string, number>(existingHighest);

  for (const s of allSales) {
    const meta = parseSaleNotesMeta(s.notes, s.createdAt);
    const parsed = parseBillNumber(meta.memoNumber);
    if (!parsed) continue;

    const fy = billFinancialYear(meta.billDate, s.createdAt);
    const docId = `${fy}_${parsed.normalisedNo}`;

    if (!takenIds.has(docId)) {
      takenIds.add(docId);
      pendingWrites.push({
        ref: doc(db, 'bill_numbers', docId),
        data: {
          fy,
          billNo: parsed.billNo,
          saleId: s.id,
          customerName: (s.customer?.name || '').trim(),
          billDate: meta.billDate,
          createdBy: actorUid,
          createdAt: s.createdAt || now,
        },
      });
    }

    if (parsed.isNumeric && parsed.numericValue !== null) {
      const prev = nextHighestByFy.get(fy) ?? 0;
      if (parsed.numericValue > prev) {
        nextHighestByFy.set(fy, parsed.numericValue);
      }
    }
  }

  nextHighestByFy.forEach((highest, fy) => {
    const hadDoc = existingSeriesSnap.docs.some((d) => d.id === fy);
    const prev = existingHighest.get(fy) ?? 0;
    if (!hadDoc || highest > prev) {
      pendingWrites.push({
        ref: doc(db, 'bill_series', fy),
        data: {
          highest,
          updatedAt: now,
        },
      });
    }
  });

  const BATCH_LIMIT = 400;
  for (let i = 0; i < pendingWrites.length; i += BATCH_LIMIT) {
    const slice = pendingWrites.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    for (const item of slice) {
      batch.set(item.ref, item.data);
    }
    await batch.commit();
  }

  await setDoc(backfillRef, {
    done: true,
    doneAt: now,
  });
}

export function ensureBillSeriesBackfill(actorUid: string): Promise<void> {
  if (!inFlightBackfill) {
    inFlightBackfill = runBillSeriesBackfill(actorUid).catch((err) => {
      inFlightBackfill = null;
      throw err;
    });
  }
  return inFlightBackfill;
}

export function useBillSeriesNext(
  billDate: string,
  enabled: boolean,
  canCreateSales: boolean,
  actorUid: string
): { fy: string; nextNumber: string; ready: boolean } {
  const fy = billFinancialYear(billDate);
  const [backfillReady, setBackfillReady] = useState(false);
  const [seriesState, setSeriesState] = useState<{ fy: string; nextNumber: string } | null>(null);

  useEffect(() => {
    if (!enabled) {
      setBackfillReady(false);
      return;
    }
    let cancelled = false;
    if (!canCreateSales || !actorUid) {
      setBackfillReady(true);
      return;
    }
    ensureBillSeriesBackfill(actorUid)
      .catch((err) => {
        console.warn('Bill series setup failed:', err?.message || err);
      })
      .finally(() => {
        if (!cancelled) setBackfillReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, canCreateSales, actorUid]);

  useEffect(() => {
    if (!enabled || !backfillReady) {
      setSeriesState(null);
      return;
    }

    const unsub = onSnapshot(
      doc(db, 'bill_series', fy),
      (snap) => {
        const highest = snap.exists() ? Number(snap.data()?.highest) || 0 : 0;
        const safeHighest = Number.isFinite(highest) && highest >= 0 ? Math.floor(highest) : 0;
        setSeriesState({ fy, nextNumber: String(safeHighest + 1) });
      },
      (err) => {
        console.warn('bill_series listener error:', err?.message || err);
        setSeriesState((prev) => prev && prev.fy === fy ? prev : { fy, nextNumber: '1' });
      }
    );

    return () => unsub();
  }, [enabled, backfillReady, fy]);

  const ready = Boolean(enabled && backfillReady && seriesState && seriesState.fy === fy);
  return {
    fy,
    nextNumber: ready && seriesState ? seriesState.nextNumber : '',
    ready,
  };
}
