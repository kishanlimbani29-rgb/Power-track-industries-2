/**
 * Quotations (price quotes).
 * Make a quotation like a sale, share it as a PDF, then turn it into a sale when the customer agrees.
 * A quotation never changes stock or the customer's khata. Only the sale made from it does.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Loader2,
  MoreVertical,
  Package,
  Pencil,
  Phone,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/AuthContext';
import { useInventory, removeUndefinedFields } from '../../context/InventoryContext';
import { useTrade } from '../../context/TradeContext';
import { InventoryItem, PartyInfo, Sale } from '../../types/inventory';
import { getItemQuantity } from '../../utils/itemResolver';
import { calcLine, docNumber, formatINR, round2, todayISODate } from '../../utils/tradeMath';
import { PdfDoc, pdfDate, pdfMoney, shareOrDownloadPdf } from '../../utils/tradePdf';
import { saleInvoiceFileName, saleInvoicePdf, saleInvoiceTitle } from '../../utils/tradeDocuments';
import { formatDate, formatShortDate, formatTime12h } from '../../utils/numberFormat';
import { buildCustomerAccounts, CustomerAccount } from './customerKhata';
import { NewSalePage } from './NewSalePage';
import { useBackClose } from './TradeUI';

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
export interface QuotationLine {
  itemId: string;
  itemName: string;
  sku?: string;
  unit: string;
  quantity: number;
  rate: number;
  discountPct: number;
  amount: number;
}

export type QuotationStatus = 'open' | 'converted' | 'lost';

export interface Quotation {
  id: string;
  quoteNumber: string; // QT-2026-0001
  status: QuotationStatus;
  customer: PartyInfo;
  lines: QuotationLine[];
  subtotal: number;
  grandTotal: number;
  // Set when the quotation was turned into a sale
  saleId?: string;
  invoiceNumber?: string;
  convertedAt?: string;
  convertedBy?: string;
  convertedByName?: string;
  // Set while the sale made from it is still being saved
  pendingSaleId?: string;
  pendingAt?: string;
  pendingBy?: string;
  pendingByName?: string;
  // Set when the customer said no
  lostAt?: string;
  lostBy?: string;
  lostByName?: string;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

type DisplayStatus = 'open' | 'converted' | 'lost';

export const quoteDisplayStatus = (q: Quotation): DisplayStatus => {
  if (q.status === 'converted') return 'converted';
  if (q.status === 'lost') return 'lost';
  return 'open';
};

const friendlyError = (err: any, fallback: string): string => {
  const msg: string = err?.message || String(err || '');
  if (/offline|network|unavailable/i.test(msg)) return 'No internet connection — nothing was saved. Please try again.';
  if (/permission|insufficient/i.test(msg)) {
    return 'You do not have permission to do this. Ask the Admin to check your role switches.';
  }
  return msg || fallback;
};

const assertOnline = () => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('No internet connection — nothing was saved. Please try again.');
  }
};

// One shared live list of quotations, used by the side menu badge and the Quotations page.
type QuoteStoreState = { list: Quotation[]; loaded: boolean; error: string | null };
const EMPTY_STATE: QuoteStoreState = { list: [], loaded: true, error: null };
const quoteStore = {
  state: { list: [], loaded: false, error: null } as QuoteStoreState,
  listeners: new Set<() => void>(),
  users: 0,
  unsub: null as null | (() => void),
};
const emitQuotes = () => quoteStore.listeners.forEach((l) => l());

function retainQuotes() {
  quoteStore.users += 1;
  if (quoteStore.unsub) return;
  quoteStore.unsub = onSnapshot(
    query(collection(db, 'quotations'), orderBy('createdAt', 'desc'), limit(500)),
    (snap) => {
      const list: Quotation[] = [];
      snap.forEach((d) => list.push({ ...(d.data() as Quotation), id: d.id }));
      quoteStore.state = { list, loaded: true, error: null };
      emitQuotes();
    },
    (err: any) => {
      console.warn('Quotations listener error:', err?.message || err);
      quoteStore.unsub = null; // the listener stops after an error; the next screen can try again
      const blocked = /permission|insufficient/i.test(err?.message || '');
      quoteStore.state = {
        ...quoteStore.state,
        loaded: true,
        error: blocked
          ? "Quotations can't load yet: the database rule for quotations isn't live. Deploy the latest firestore.rules from AI Studio."
          : friendlyError(err, 'Could not load quotations.'),
      };
      emitQuotes();
    }
  );
}

function releaseQuotes() {
  quoteStore.users = Math.max(0, quoteStore.users - 1);
  if (quoteStore.users > 0) return;
  if (quoteStore.unsub) quoteStore.unsub();
  quoteStore.unsub = null;
  quoteStore.state = { list: [], loaded: false, error: null };
}

export function useQuotations(enabled: boolean): QuoteStoreState {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const listener = () => setTick((t) => t + 1);
    quoteStore.listeners.add(listener);
    retainQuotes();
    listener();
    return () => {
      quoteStore.listeners.delete(listener);
      releaseQuotes();
    };
  }, [enabled]);
  return enabled ? quoteStore.state : EMPTY_STATE;
}

/** Open quotations (not converted, not lost), for the side menu badge. */
export function useOpenQuotationCount(enabled: boolean): number {
  const { list } = useQuotations(enabled);
  return useMemo(() => list.filter((q) => quoteDisplayStatus(q) === 'open').length, [list]);
}

/**
 * New Sale saves in the background. Mark the quotation as converted only once that sale
 * is really saved, so a failed sale never leaves the quotation marked as billed.
 */
const convertWatchers = new Map<string, () => void>();
function watchConversion(quoteId: string, saleId: string, by: { uid: string; name: string }) {
  if (convertWatchers.has(quoteId)) return;
  let unsub: null | (() => void) = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer) clearTimeout(timer);
    if (unsub) unsub();
    convertWatchers.delete(quoteId);
  };
  convertWatchers.set(quoteId, stop);
  timer = setTimeout(stop, 10 * 60 * 1000);
  unsub = onSnapshot(
    doc(db, 'sales', saleId),
    (snap) => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      const sale = snap.data() as Sale;
      stop();
      const now = new Date().toISOString();
      updateDoc(doc(db, 'quotations', quoteId), {
        status: 'converted',
        saleId,
        invoiceNumber: sale.invoiceNumber || '',
        convertedAt: now,
        convertedBy: by.uid,
        convertedByName: by.name || '',
        pendingSaleId: deleteField(),
        pendingAt: deleteField(),
        pendingBy: deleteField(),
        pendingByName: deleteField(),
        updatedAt: now,
      }).catch((e: any) => console.warn('Could not mark quotation as converted:', e?.message || e));
    },
    () => stop()
  );
}

interface QuoteInput {
  customer: PartyInfo;
  lines: QuotationLine[];
}

const cleanParty = (p: PartyInfo): PartyInfo =>
  removeUndefinedFields({
    name: (p.name || '').trim().replace(/\s+/g, ' '),
    phone: p.phone?.trim() || undefined,
    gstin: p.gstin?.trim().toUpperCase() || undefined,
    address: p.address?.trim() || undefined,
  });

const totalsFor = (lines: QuotationLine[]) => {
  const subtotal = round2(lines.reduce((a, l) => a + (Number(l.amount) || 0), 0));
  return { subtotal, grandTotal: subtotal };
};

async function createQuotation(input: QuoteInput, user: { uid: string; name: string }): Promise<Quotation> {
  assertOnline();
  const ref = doc(collection(db, 'quotations'));
  const now = new Date().toISOString();
  const lines = removeUndefinedFields(input.lines);
  const totals = totalsFor(lines);
  try {
    return await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', `quotation_${new Date().getFullYear()}`);
      const snap = await tx.get(counterRef);
      const current = snap.exists() ? Number((snap.data() as any).value) || 0 : 0;
      const next = current + 1;
      if (snap.exists()) tx.update(counterRef, { value: next, updatedAt: now });
      else tx.set(counterRef, { value: 1, updatedAt: now });
      const quote: Quotation = removeUndefinedFields({
        id: ref.id,
        quoteNumber: docNumber('QT', snap.exists() ? next : 1),
        status: 'open' as QuotationStatus,
        customer: cleanParty(input.customer),
        lines,
        ...totals,
        createdBy: user.uid,
        createdByName: user.name || undefined,
        createdAt: now,
        updatedAt: now,
      });
      tx.set(ref, quote);
      return quote;
    });
  } catch (err) {
    throw new Error(friendlyError(err, 'The quotation could not be saved.'));
  }
}

async function updateQuotation(id: string, input: QuoteInput): Promise<void> {
  assertOnline();
  const lines = removeUndefinedFields(input.lines);
  try {
    await updateDoc(doc(db, 'quotations', id), {
      customer: cleanParty(input.customer),
      lines,
      ...totalsFor(lines),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    throw new Error(friendlyError(err, 'The quotation could not be saved.'));
  }
}

async function setQuotationLost(id: string, lost: boolean, user: { uid: string; name: string }): Promise<void> {
  assertOnline();
  const now = new Date().toISOString();
  try {
    await updateDoc(
      doc(db, 'quotations', id),
      lost
        ? { status: 'lost', lostAt: now, lostBy: user.uid, lostByName: user.name || '', updatedAt: now }
        : { status: 'open', lostAt: deleteField(), lostBy: deleteField(), lostByName: deleteField(), updatedAt: now }
    );
  } catch (err) {
    throw new Error(friendlyError(err, 'Could not change the quotation.'));
  }
}

async function clearPendingSale(id: string): Promise<void> {
  assertOnline();
  try {
    await updateDoc(doc(db, 'quotations', id), {
      pendingSaleId: deleteField(),
      pendingAt: deleteField(),
      pendingBy: deleteField(),
      pendingByName: deleteField(),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    throw new Error(friendlyError(err, 'Could not change the quotation.'));
  }
}

async function deleteQuotation(id: string): Promise<void> {
  assertOnline();
  try {
    await deleteDoc(doc(db, 'quotations', id));
  } catch (err) {
    throw new Error(friendlyError(err, 'Could not delete the quotation.'));
  }
}

// ---------------------------------------------------------------------------
// PDF (matches the design: title and date, customer, items and totals only)
// ---------------------------------------------------------------------------
export function quotationPdf(q: Quotation): Blob {
  const pdf = new PdfDoc();
  pdf.text(pdf.left, pdf.y + 14, 'QUOTATION', 13, { bold: true });
  pdf.text(pdf.left, pdf.y + 30, `Date: ${pdfDate(q.createdAt)}`, 10, { gray: true });
  pdf.y += 42;
  pdf.line(pdf.left, pdf.y, pdf.right, pdf.y, 1.2, false);
  pdf.gap(14);

  const startY = pdf.y;
  pdf.text(pdf.left, pdf.y + 9, 'QUOTATION FOR', 8, { bold: true, gray: true });
  pdf.y += 14;
  pdf.para(q.customer?.name || '', 12, { bold: true, width: pdf.width / 2 });
  if (q.customer?.address) pdf.para(q.customer.address, 9, { width: pdf.width / 2, gray: true });
  if (q.customer?.phone) pdf.para(`Phone: ${q.customer.phone}`, 9, { width: pdf.width / 2 });
  const leftEnd = pdf.y;
  pdf.text(pdf.right, startY + 9, `Items: ${q.lines.length}`, 9, { align: 'right', gray: true });
  pdf.y = Math.max(leftEnd, startY + 16);
  pdf.gap(12);

  pdf.table(
    [
      { title: 'Item', frac: 0.44 },
      { title: 'Qty', frac: 0.14, align: 'right' },
      { title: 'Rate', frac: 0.14, align: 'right' },
      { title: 'Disc', frac: 0.1, align: 'right' },
      { title: 'Amount', frac: 0.18, align: 'right' },
    ],
    q.lines.map((l) => [
      l.itemName + (l.sku ? ` (${l.sku})` : ''),
      `${l.quantity} ${l.unit}`,
      l.rate === 0 ? 'FREE' : pdfMoney(l.rate).replace('Rs. ', ''),
      l.discountPct ? `${l.discountPct}%` : '-',
      l.rate === 0 ? 'FREE' : pdfMoney(l.amount).replace('Rs. ', ''),
    ])
  );
  pdf.gap(10);
  pdf.totals([
    { label: 'Subtotal', value: pdfMoney(q.subtotal) },
    { label: 'Quotation total', value: pdfMoney(q.grandTotal), bold: true },
  ]);
  return pdf.toBlob();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const fmtMoney = (n: number): string => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};

const dayKeyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const toLocalDayKey = (iso?: string): string => {
  if (!iso) return todayISODate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? todayISODate() : dayKeyOf(d);
};

const addDaysKey = (dayKey: string, days: number): string => {
  const d = new Date(`${dayKey}T00:00:00`);
  d.setDate(d.getDate() + days);
  return dayKeyOf(d);
};

const dayHeading = (dayKey: string, today: string): string => {
  if (dayKey === today) return 'TODAY';
  if (dayKey === addDaysKey(today, -1)) return 'YESTERDAY';
  return formatShortDate(dayKey, true).toUpperCase();
};

const itemPreview = (lines: { itemName: string; quantity: number }[]): string => {
  if (!lines || lines.length === 0) return '';
  const head = lines
    .slice(0, 2)
    .map((l) => `${l.itemName} × ${l.quantity}`)
    .join(', ');
  return head + (lines.length > 2 ? ` +${lines.length - 2}` : '');
};

const initials = (name: string): string =>
  (name || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase() || '?';

const guessNextNumber = (list: Quotation[]): string => {
  const re = new RegExp(`^QT-${new Date().getFullYear()}-(\\d+)$`);
  let max = 0;
  for (const q of list) {
    const m = (q.quoteNumber || '').match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return docNumber('QT', max + 1);
};

/** Extra line under the status. Empty for an open quotation (the Open pill says it all). */
const statusLine = (q: Quotation, invoiceNumber?: string): string => {
  const st = quoteDisplayStatus(q);
  if (st === 'converted') return invoiceNumber ? `Billed as ${invoiceNumber}` : 'Converted to sale';
  if (st === 'lost') return q.lostAt ? `Marked lost on ${formatShortDate(q.lostAt, true)}` : 'Marked lost';
  if (q.pendingSaleId) return 'Making invoice…';
  return '';
};

const STATUS_META: Record<DisplayStatus, { label: string; cls: string }> = {
  open: { label: 'Open', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  converted: { label: 'Converted', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  lost: { label: 'Lost', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

const StatusPill: React.FC<{ status: DisplayStatus }> = ({ status }) => (
  <span
    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_META[status].cls}`}
  >
    {STATUS_META[status].label}
  </span>
);

const BackTitle: React.FC<{ title: string; subtitle?: string; onBack: () => void; right?: React.ReactNode }> = ({
  title,
  subtitle,
  onBack,
  right,
}) => (
  <div className="flex items-center gap-3">
    <button
      type="button"
      onClick={onBack}
      aria-label="Back"
      className="w-10 h-10 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 flex items-center justify-center shrink-0 cursor-pointer"
    >
      <ArrowLeft className="w-4 h-4" />
    </button>
    <div className="min-w-0 flex-1">
      <h2 className="text-base font-extrabold text-slate-900 truncate">{title}</h2>
      {subtitle && <p className="text-[11px] text-slate-500 truncate">{subtitle}</p>}
    </div>
    {right}
  </div>
);

const ErrorNote: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-start gap-2">
      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
      <span>{message}</span>
    </div>
  ) : null;

/** Small confirm box. It doesn't touch the Back history, so it never fights with page navigation. */
const ConfirmBox: React.FC<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({ open, title, message, confirmLabel, danger, busy, error, onCancel, onConfirm }) => {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/60 flex items-end sm:items-center justify-center sm:p-4"
      onClick={() => !busy && onCancel()}
    >
      <div
        className="bg-white w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl space-y-3"
        style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-base font-bold text-slate-900">{title}</h3>
        <p className="text-xs text-slate-600 leading-relaxed">{message}</p>
        <ErrorNote message={error || null} />
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            Go back
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`py-2.5 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${
              danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-slate-900 hover:bg-slate-800'
            }`}
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
type QuoteView =
  | { kind: 'detail'; id: string }
  | { kind: 'form'; editId?: string | null; copyFromId?: string | null }
  | { kind: 'convert'; id: string };

export const QuotationsView: React.FC = () => {
  const { permissions, realUserName, realUserUid } = useAuth();
  const { items, showActionToast } = useInventory();
  const { sales, salesReturns, customerAdvances, savedCustomers } = useTrade();
  const { list, loaded, error } = useQuotations(permissions.canViewSalesOption);
  const user = useMemo(() => ({ uid: realUserUid, name: realUserName }), [realUserUid, realUserName]);

  // Sub-pages work like a stack, in step with the phone's Back button.
  const [stack, setStack] = useState<QuoteView[]>([]);
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const skipGuardRef = useRef(false);
  const formDirtyRef = useRef(false);
  const newSaleBackRef = useRef<(() => void) | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  // A quotation just saved shows at once, before the live list catches up.
  const [justSaved, setJustSaved] = useState<Record<string, Quotation>>({});

  const allCustomers = useMemo(
    () => buildCustomerAccounts(sales, salesReturns, customerAdvances, savedCustomers),
    [sales, salesReturns, customerAdvances, savedCustomers]
  );

  const byId = useMemo(() => {
    const m = new Map<string, Quotation>();
    Object.values(justSaved).forEach((q) => m.set(q.id, q));
    list.forEach((q) => m.set(q.id, q));
    return m;
  }, [list, justSaved]);

  const saleById = useMemo(() => new Map(sales.map((s) => [s.id, s])), [sales]);

  // Finish any conversion whose sale was still being saved (also after the app was reopened)
  useEffect(() => {
    for (const q of list) {
      if (q.status === 'open' && q.pendingSaleId) {
        watchConversion(q.id, q.pendingSaleId, { uid: q.pendingBy || user.uid, name: q.pendingByName || user.name });
      }
    }
  }, [list, user]);

  const setStackNow = useCallback((next: QuoteView[]) => {
    stackRef.current = next;
    setStack(next);
  }, []);

  const pushView = useCallback(
    (v: QuoteView) => {
      const next = [...stackRef.current, v];
      setStackNow(next);
      window.history.pushState({ quotesDepth: next.length }, '');
    },
    [setStackNow]
  );

  const replaceTop = useCallback(
    (v: QuoteView) => {
      const cur = stackRef.current;
      setStackNow(cur.length ? [...cur.slice(0, -1), v] : [v]);
    },
    [setStackNow]
  );

  /** Leave the current sub-page without any "discard?" question. */
  const leaveTop = useCallback(() => {
    const cur = stackRef.current;
    if (cur.length === 0) return;
    if (window.history.state?.quotesDepth === cur.length) {
      skipGuardRef.current = true;
      window.history.back();
    } else {
      setStackNow(cur.slice(0, -1));
    }
  }, [setStackNow]);

  /** On-screen back arrow: same as the phone's Back button. */
  const requestBack = useCallback(() => {
    const top = stackRef.current[stackRef.current.length - 1];
    if (top?.kind === 'form' && formDirtyRef.current) {
      setDiscardOpen(true);
      return;
    }
    leaveTop();
  }, [leaveTop]);

  useEffect(() => {
    const onPop = () => {
      const st = window.history.state;
      const cur = stackRef.current;
      let depth = 0;
      if (st && typeof st.quotesDepth === 'number') depth = st.quotesDepth;
      else if (st && (st.tradeModal || st.modalOpen) && !skipGuardRef.current) return; // a pop-up's own step
      if (depth >= cur.length) {
        skipGuardRef.current = false;
        return; // a pop-up closed, or not ours
      }
      if (!skipGuardRef.current) {
        const top = cur[cur.length - 1];
        if (top.kind === 'convert' && newSaleBackRef.current) {
          window.history.pushState({ quotesDepth: cur.length }, '');
          newSaleBackRef.current();
          return;
        }
        if (top.kind === 'form' && formDirtyRef.current) {
          window.history.pushState({ quotesDepth: cur.length }, '');
          setDiscardOpen(true);
          return;
        }
      }
      skipGuardRef.current = false;
      setStackNow(cur.slice(0, depth));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [setStackNow]);

  const top = stack[stack.length - 1];

  const discardBox = (
    <ConfirmBox
      open={discardOpen}
      title="Discard this quotation?"
      message="Your changes will not be saved."
      confirmLabel="Discard"
      danger
      onCancel={() => setDiscardOpen(false)}
      onConfirm={() => {
        setDiscardOpen(false);
        formDirtyRef.current = false;
        leaveTop();
      }}
    />
  );

  // ---- Convert to sale: the normal New Sale page, filled from the quotation
  if (top?.kind === 'convert') {
    const q = byId.get(top.id);
    if (!q) {
      return (
        <div className="max-w-3xl mx-auto space-y-4">
          <BackTitle title="Convert to sale" onBack={leaveTop} />
          <ErrorNote message="This quotation was not found. It may have been deleted." />
        </div>
      );
    }
    return (
      <NewSalePage
        initialCustomer={q.customer}
        initialLines={q.lines.map((l) => ({
          itemId: l.itemId,
          quantity: l.quantity,
          rate: l.rate,
          discountPct: l.discountPct || 0,
        }))}
        customerAccounts={allCustomers}
        backHandlerRef={newSaleBackRef}
        onCancel={leaveTop}
        onSaved={(draft) => {
          const now = new Date().toISOString();
          updateDoc(doc(db, 'quotations', q.id), {
            pendingSaleId: draft.id,
            pendingAt: now,
            pendingBy: user.uid,
            pendingByName: user.name || '',
            updatedAt: now,
          }).catch((e: any) => console.warn('Could not note the sale on the quotation:', e?.message || e));
          watchConversion(q.id, draft.id, user);
          leaveTop();
        }}
      />
    );
  }

  // ---- New / edit / copy
  if (top?.kind === 'form') {
    const editing = top.editId ? byId.get(top.editId) || null : null;
    const copyFrom = top.copyFromId ? byId.get(top.copyFromId) || null : null;
    return (
      <>
        <QuoteForm
          key={`${top.editId || ''}|${top.copyFromId || ''}`}
          editing={editing}
          copyFrom={copyFrom}
          numberPreview={editing ? editing.quoteNumber : guessNextNumber(list)}
          customers={allCustomers}
          items={items}
          dirtyRef={formDirtyRef}
          onBack={requestBack}
          onSave={async (input) => {
            if (editing) {
              await updateQuotation(editing.id, input);
              formDirtyRef.current = false;
              showActionToast(`${editing.quoteNumber} saved`, input.customer.name, 'success');
              leaveTop();
              return;
            }
            const saved = await createQuotation(input, user);
            formDirtyRef.current = false;
            setJustSaved((m) => ({ ...m, [saved.id]: saved }));
            showActionToast(`${saved.quoteNumber} saved`, saved.customer.name, 'success');
            replaceTop({ kind: 'detail', id: saved.id });
          }}
        />
        {discardBox}
      </>
    );
  }

  // ---- One quotation
  if (top?.kind === 'detail') {
    const q = byId.get(top.id);
    if (!q) {
      return (
        <div className="max-w-3xl mx-auto space-y-4">
          <BackTitle title="Quotation" onBack={leaveTop} />
          {loaded ? (
            <ErrorNote message="This quotation was not found. It may have been deleted." />
          ) : (
            <div className="py-10 flex justify-center">
              <Loader2 className="w-5 h-5 text-slate-400 animate-spin" />
            </div>
          )}
        </div>
      );
    }
    const sale = q.saleId ? saleById.get(q.saleId) || null : null;
    return (
      <QuoteDetail
        quote={q}
        sale={sale}
        canCreate={permissions.canCreateSales}
        canEdit={permissions.canEditSales}
        canDelete={permissions.canDeleteSales}
        user={user}
        onBack={leaveTop}
        onEdit={() => pushView({ kind: 'form', editId: q.id })}
        onCopy={() => pushView({ kind: 'form', copyFromId: q.id })}
        onConvert={() => pushView({ kind: 'convert', id: q.id })}
        onDeleted={() => {
          showActionToast(`${q.quoteNumber} deleted`, undefined, 'success');
          leaveTop();
        }}
        onMessage={(title, message, isError) => showActionToast(title, message, isError ? 'error' : 'success')}
      />
    );
  }

  // ---- List
  return (
    <QuoteList
      list={list}
      loaded={loaded}
      error={error}
      saleById={saleById}
      canCreate={permissions.canCreateSales}
      onOpen={(id) => pushView({ kind: 'detail', id })}
      onNew={() => pushView({ kind: 'form' })}
    />
  );
};

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------
type StatusFilter = 'all' | DisplayStatus;
type PeriodFilter = '30d' | '90d' | 'year' | 'all';

const QuoteList: React.FC<{
  list: Quotation[];
  loaded: boolean;
  error: string | null;
  saleById: Map<string, Sale>;
  canCreate: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
}> = ({ list, loaded, error, saleById, canCreate, onOpen, onNew }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [period, setPeriod] = useState<PeriodFilter>('30d');
  const today = todayISODate();

  const fromKey =
    period === '30d'
      ? addDaysKey(today, -29)
      : period === '90d'
      ? addDaysKey(today, -89)
      : period === 'year'
      ? `${today.slice(0, 4)}-01-01`
      : '';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list.filter((x) => {
      if (fromKey && toLocalDayKey(x.createdAt) < fromKey) return false;
      if (statusFilter !== 'all' && quoteDisplayStatus(x) !== statusFilter) return false;
      if (!q) return true;
      return (
        (x.quoteNumber || '').toLowerCase().includes(q) ||
        (x.customer?.name || '').toLowerCase().includes(q) ||
        (x.customer?.phone || '').toLowerCase().includes(q) ||
        (x.lines || []).some((l) => (l.itemName || '').toLowerCase().includes(q))
      );
    });
  }, [list, search, statusFilter, fromKey, today]);

  const groups = useMemo(() => {
    const map = new Map<string, Quotation[]>();
    for (const q of filtered) {
      const k = toLocalDayKey(q.createdAt);
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(q);
    }
    return Array.from(map.entries())
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([dayKey, rows]) => ({ dayKey, rows, total: round2(rows.reduce((a, r) => a + (r.grandTotal || 0), 0)) }));
  }, [filtered]);

  const openQuotes = useMemo(() => list.filter((q) => quoteDisplayStatus(q) === 'open'), [list]);
  const openTotal = round2(openQuotes.reduce((a, q) => a + (q.grandTotal || 0), 0));

  return (
    <div className="max-w-3xl mx-auto space-y-3 pb-24">
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Quotation, customer, phone…"
          aria-label="Search quotations"
          className="w-full pl-9 pr-3 py-2.5 text-sm rounded-xl border border-slate-200 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-500"
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          aria-label="Status"
          className="w-full px-3 py-2.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
        >
          <option value="all">Status: All</option>
          <option value="open">Open</option>
          <option value="converted">Converted</option>
          <option value="lost">Lost</option>
        </select>
        <select
          value={period}
          onChange={(e) => setPeriod(e.target.value as PeriodFilter)}
          aria-label="Period"
          className="w-full px-3 py-2.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
        >
          <option value="30d">30 days</option>
          <option value="90d">90 days</option>
          <option value="year">This year</option>
          <option value="all">All time</option>
        </select>
      </div>

      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-600">
          {filtered.length} quotation{filtered.length === 1 ? '' : 's'}
        </span>
        {openQuotes.length > 0 && (
          <span className="px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold">
            {openQuotes.length} open · <span className="font-mono tabular-nums">{fmtMoney(openTotal)}</span>
          </span>
        )}
      </div>

      <ErrorNote message={error} />

      {!loaded ? (
        <div className="py-12 flex justify-center">
          <Loader2 className="w-5 h-5 text-slate-400 animate-spin" />
        </div>
      ) : groups.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
          <div className="w-11 h-11 mx-auto rounded-2xl bg-purple-50 border border-purple-200 text-purple-600 flex items-center justify-center">
            <FileText className="w-5 h-5" />
          </div>
          <p className="text-sm font-bold text-slate-800">
            {list.length === 0 ? 'No quotations yet' : 'No quotations match'}
          </p>
          <p className="text-xs text-slate-500">
            {list.length === 0
              ? canCreate
                ? 'Tap ＋ to make your first quotation.'
                : 'Quotations made by your team will show here.'
              : 'Try another search, status or period.'}
          </p>
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.dayKey} className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
            <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[10px] font-bold tracking-wider text-slate-500">
              <span>
                {dayHeading(g.dayKey, today)} · {g.rows.length} QUOTATION{g.rows.length === 1 ? '' : 'S'}
              </span>
              <span className="font-mono tabular-nums">{fmtMoney(g.total)}</span>
            </div>
            {g.rows.map((q) => {
              const st = quoteDisplayStatus(q);
              const inv = q.saleId ? saleById.get(q.saleId)?.invoiceNumber || q.invoiceNumber : q.invoiceNumber;
              const line = statusLine(q, inv);
              const time = q.createdAt && q.createdAt.length > 10 ? formatTime12h(q.createdAt) : '';
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => onOpen(q.id)}
                  className="w-full text-left px-3 py-2.5 flex items-center justify-between gap-3 border-b border-slate-100 last:border-b-0 hover:bg-slate-50 transition cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-bold text-slate-900 truncate">{q.customer?.name || '—'}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      <span className="font-mono">{q.quoteNumber}</span>
                      {time ? ` · ${time}` : ''} · {itemPreview(q.lines)}
                    </div>
                    {line && (
                      <div
                        className={`text-[11px] mt-0.5 truncate ${
                          st === 'converted' ? 'text-emerald-700 font-semibold' : 'text-slate-500'
                        }`}
                      >
                        {line}
                      </div>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`font-mono tabular-nums font-bold text-[13px] ${
                        st === 'lost' ? 'text-slate-500' : 'text-slate-900'
                      }`}
                    >
                      {fmtMoney(q.grandTotal)}
                    </div>
                    <div className="mt-1">
                      <StatusPill status={st} />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        ))
      )}

      {canCreate && (
        <button
          type="button"
          onClick={onNew}
          aria-label="New quotation"
          title="New quotation"
          style={{ bottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
          className="fixed right-5 z-30 w-14 h-14 rounded-full bg-purple-600 hover:bg-purple-700 text-white shadow-lg shadow-purple-600/30 flex items-center justify-center transition active:scale-95 cursor-pointer"
        >
          <Plus className="w-7 h-7" />
        </button>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// One quotation
// ---------------------------------------------------------------------------
const QuoteDetail: React.FC<{
  quote: Quotation;
  sale: Sale | null;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  user: { uid: string; name: string };
  onBack: () => void;
  onEdit: () => void;
  onCopy: () => void;
  onConvert: () => void;
  onDeleted: () => void;
  onMessage: (title: string, message?: string, isError?: boolean) => void;
}> = ({ quote: q, sale, canCreate, canEdit, canDelete, user, onBack, onEdit, onCopy, onConvert, onDeleted, onMessage }) => {
  const st = quoteDisplayStatus(q);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | 'delete' | 'lost'>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // While a sale from this quotation is being saved, re-check every 30 seconds
  const [, setClock] = useState(0);
  useEffect(() => {
    if (!q.pendingSaleId) return;
    const t = setInterval(() => setClock((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, [q.pendingSaleId]);

  const invoiceNumber = sale?.invoiceNumber || q.invoiceNumber;
  const detailLine = statusLine(q, invoiceNumber);
  const pendingMinutes = q.pendingAt ? (Date.now() - new Date(q.pendingAt).getTime()) / 60000 : 0;
  const canConvertNow = canCreate && st === 'open';

  const runPdf = async (mode: 'share' | 'download') => {
    setMenuOpen(false);
    try {
      await shareOrDownloadPdf(quotationPdf(q), `${q.quoteNumber}.pdf`, `Quotation ${q.quoteNumber}`, mode);
    } catch (e: any) {
      onMessage('PDF failed', e?.message || 'Could not create the PDF.', true);
    }
  };

  const runInvoicePdf = async () => {
    if (!sale) return;
    try {
      await shareOrDownloadPdf(saleInvoicePdf(sale), saleInvoiceFileName(sale), saleInvoiceTitle(sale), 'share');
    } catch (e: any) {
      onMessage('PDF failed', e?.message || 'Could not create the PDF.', true);
    }
  };

  const doConfirm = async () => {
    setBusy(true);
    setActionError(null);
    try {
      if (confirm === 'delete') {
        await deleteQuotation(q.id);
        setConfirm(null);
        onDeleted();
        return;
      }
      if (confirm === 'lost') {
        await setQuotationLost(q.id, true, user);
        setConfirm(null);
        onMessage(`${q.quoteNumber} marked as lost`);
      }
    } catch (e: any) {
      setActionError(e?.message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const reopen = async () => {
    setMenuOpen(false);
    try {
      await setQuotationLost(q.id, false, user);
      onMessage(`${q.quoteNumber} is open again`);
    } catch (e: any) {
      onMessage('Could not reopen', e?.message, true);
    }
  };

  const retryPending = async () => {
    try {
      await clearPendingSale(q.id);
    } catch (e: any) {
      onMessage('Could not reset', e?.message, true);
    }
  };

  const menuItems: { label: string; icon: React.ElementType; onClick: () => void; danger?: boolean }[] = [];
  menuItems.push({ label: 'Download PDF', icon: Download, onClick: () => runPdf('download') });
  if (canCreate) menuItems.push({ label: 'Make a copy', icon: Copy, onClick: () => { setMenuOpen(false); onCopy(); } });
  if (canCreate && q.status === 'open' && !q.pendingSaleId) {
    menuItems.push({ label: 'Mark as lost', icon: Ban, onClick: () => { setMenuOpen(false); setActionError(null); setConfirm('lost'); } });
  }
  if (canCreate && q.status === 'lost') menuItems.push({ label: 'Reopen', icon: RotateCcw, onClick: reopen });
  if (canDelete) {
    menuItems.push({ label: 'Delete', icon: Trash2, danger: true, onClick: () => { setMenuOpen(false); setActionError(null); setConfirm('delete'); } });
  }

  return (
    <div className="max-w-3xl mx-auto space-y-3 pb-10">
      <BackTitle
        title={q.quoteNumber}
        subtitle="Quotation"
        onBack={onBack}
        right={
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="More options"
              className="w-10 h-10 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 top-11 z-40 w-48 bg-white border border-slate-200 rounded-2xl shadow-xl py-1.5">
                {menuItems.map((m) => {
                  const Icon = m.icon;
                  return (
                    <button
                      key={m.label}
                      type="button"
                      onClick={m.onClick}
                      className={`w-full px-3.5 py-2.5 text-left text-sm font-semibold flex items-center gap-2.5 hover:bg-slate-50 cursor-pointer ${
                        m.danger ? 'text-rose-600' : 'text-slate-700'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {m.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        }
      />

      {/* Summary */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-2xs">
        <div className="flex items-center gap-2 flex-wrap">
          <StatusPill status={st} />
          {detailLine && <span className="text-xs text-slate-600">{detailLine}</span>}
        </div>
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-indigo-50 border border-indigo-100 text-indigo-700 font-black text-xs flex items-center justify-center shrink-0">
            {initials(q.customer?.name || '')}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-extrabold text-slate-900 truncate">{q.customer?.name}</div>
            <div className="text-xs text-slate-500 truncate">
              {[q.customer?.address, q.customer?.phone].filter(Boolean).join(' · ') || 'No phone or address'}
            </div>
          </div>
          {q.customer?.phone && (
            <a
              href={`tel:${q.customer.phone.replace(/[^\d+]/g, '')}`}
              aria-label={`Call ${q.customer.name}`}
              className="w-10 h-10 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center shrink-0"
            >
              <Phone className="w-4 h-4" />
            </a>
          )}
        </div>
        <div className="pt-3 border-t border-slate-100 flex items-end justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Quoted total</span>
          <span className="text-xl font-black font-mono tabular-nums text-slate-900">{fmtMoney(q.grandTotal)}</span>
        </div>
      </div>

      {/* Items */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="px-4 py-2.5 bg-slate-50/70 border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-700">
          Items ({q.lines.length})
        </div>
        {q.lines.map((l) => (
          <div key={l.itemId} className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[13px] font-bold text-slate-900 truncate">{l.itemName}</div>
              <div className="text-[11px] text-slate-500">
                {l.quantity} {l.unit} × <span className="font-mono">{fmtMoney(l.rate)}</span>
                {l.discountPct ? ` · ${l.discountPct}% off` : ''}
              </div>
            </div>
            <div className="font-mono tabular-nums font-bold text-[13px] text-slate-900 shrink-0">{fmtMoney(l.amount)}</div>
          </div>
        ))}
        <div className="px-4 py-3 bg-slate-50 flex items-center justify-between">
          <span className="text-xs font-bold text-slate-700">Total</span>
          <span className="font-mono tabular-nums font-black text-sm text-slate-900">{fmtMoney(q.grandTotal)}</span>
        </div>
      </div>

      <p className="text-[11px] text-slate-500">
        Made by {q.createdByName || 'team member'} · {formatDate(q.createdAt)}
        {q.createdAt && q.createdAt.length > 10 ? `, ${formatTime12h(q.createdAt)}` : ''}
      </p>

      {/* Actions */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => runPdf('share')}
          className="py-3 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-800 hover:bg-slate-50 flex items-center justify-center gap-2 cursor-pointer"
        >
          <Share2 className="w-4 h-4" />
          Share PDF
        </button>
        {canEdit && q.status === 'open' && !q.pendingSaleId ? (
          <button
            type="button"
            onClick={onEdit}
            className="py-3 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-800 hover:bg-slate-50 flex items-center justify-center gap-2 cursor-pointer"
          >
            <Pencil className="w-4 h-4" />
            Edit
          </button>
        ) : (
          <button
            type="button"
            onClick={() => runPdf('download')}
            className="py-3 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-800 hover:bg-slate-50 flex items-center justify-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Download
          </button>
        )}
      </div>

      {st === 'converted' && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold text-emerald-800">
              Billed as <span className="font-mono">{invoiceNumber || 'a sale'}</span>
            </div>
            <div className="text-[11px] text-emerald-700">
              {q.convertedAt ? `On ${formatDate(q.convertedAt)}` : ''}
              {q.convertedByName ? ` by ${q.convertedByName}` : ''}. Find it in Sales.
            </div>
          </div>
          {sale && (
            <button
              type="button"
              onClick={runInvoicePdf}
              className="px-3 py-2 rounded-xl bg-white border border-emerald-200 text-xs font-bold text-emerald-800 flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Receipt className="w-3.5 h-3.5" />
              Invoice
            </button>
          )}
        </div>
      )}

      {st === 'lost' && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 flex items-center gap-3">
          <Ban className="w-5 h-5 text-rose-600 shrink-0" />
          <div className="min-w-0 flex-1 text-xs text-rose-800">
            <b>Marked as lost</b>
            {q.lostByName ? ` by ${q.lostByName}` : ''}. Reopen it if the customer comes back.
          </div>
          {canCreate && (
            <button
              type="button"
              onClick={reopen}
              className="px-3 py-2 rounded-xl bg-white border border-rose-200 text-xs font-bold text-rose-700 flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reopen
            </button>
          )}
        </div>
      )}

      {canConvertNow && q.pendingSaleId && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-800">
            <Loader2 className="w-4 h-4 animate-spin" />
            Making the invoice…
          </div>
          {pendingMinutes > 2 ? (
            <>
              <p className="text-xs text-amber-800">
                The invoice isn't confirmed yet. If you can't find it in Sales, tap Try again.
              </p>
              <button
                type="button"
                onClick={retryPending}
                className="px-3 py-2 rounded-xl bg-white border border-amber-300 text-xs font-bold text-amber-800 cursor-pointer"
              >
                Try again
              </button>
            </>
          ) : (
            <p className="text-xs text-amber-800">This page updates by itself when the sale is saved.</p>
          )}
        </div>
      )}

      {canConvertNow && !q.pendingSaleId && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={onConvert}
            className="w-full py-3.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm cursor-pointer active:scale-99"
          >
            <ArrowRight className="w-4 h-4" />
            Convert to sale
          </button>
          <p className="text-[11px] text-slate-500 text-center">
            Opens New Sale with these items. Stock goes out only when you save the sale.
          </p>
        </div>
      )}

      <ConfirmBox
        open={confirm !== null}
        title={confirm === 'delete' ? `Delete ${q.quoteNumber}?` : `Mark ${q.quoteNumber} as lost?`}
        message={
          confirm === 'delete'
            ? q.status === 'converted'
              ? 'The quotation is removed. The sale made from it stays in Sales.'
              : 'This quotation will be removed. This cannot be undone.'
            : 'Use this when the customer said no. You can reopen it later.'
        }
        confirmLabel={confirm === 'delete' ? 'Delete' : 'Mark as lost'}
        danger={confirm === 'delete'}
        busy={busy}
        error={actionError}
        onCancel={() => setConfirm(null)}
        onConfirm={doConfirm}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// New / edit form (same layout as New Sale)
// ---------------------------------------------------------------------------
interface FormRow {
  key: string;
  itemId: string;
  fallbackName: string;
  fallbackUnit: string;
  quantity: string;
  rate: string;
  discountPct: number;
}

let rowSeq = 0;
const makeRowKey = () => `qr-${Date.now().toString(36)}-${(rowSeq++).toString(36)}`;

const rowsFromQuote = (q: Quotation | null): FormRow[] =>
  (q?.lines || []).map((l) => ({
    key: makeRowKey(),
    itemId: l.itemId,
    fallbackName: l.itemName,
    fallbackUnit: l.unit,
    quantity: String(l.quantity),
    rate: String(l.rate),
    discountPct: l.discountPct || 0,
  }));

const QuoteForm: React.FC<{
  editing: Quotation | null;
  copyFrom: Quotation | null;
  numberPreview: string;
  customers: CustomerAccount[];
  items: InventoryItem[];
  dirtyRef: React.MutableRefObject<boolean>;
  onBack: () => void;
  onSave: (input: QuoteInput) => Promise<void>;
}> = ({ editing, copyFrom, numberPreview, customers, items, dirtyRef, onBack, onSave }) => {
  const source = editing || copyFrom;
  const [customerName, setCustomerName] = useState(source?.customer?.name || '');
  const [customerPhone, setCustomerPhone] = useState(source?.customer?.phone || '');
  const [customerAddress, setCustomerAddress] = useState(source?.customer?.address || '');
  const [customerGstin] = useState(source?.customer?.gstin || '');
  const [customerOpen, setCustomerOpen] = useState(false);
  const customerBoxRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<FormRow[]>(() => rowsFromQuote(source));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // "Discard?" check
  const initialSig = useRef<string | null>(null);
  const signature = JSON.stringify([
    customerName.trim(),
    customerPhone.trim(),
    customerAddress.trim(),
    rows.map((r) => [r.itemId, r.quantity, r.rate]),
  ]);
  if (initialSig.current === null) initialSig.current = signature;
  const isDirty = signature !== initialSig.current;
  useEffect(() => {
    dirtyRef.current = isDirty;
  }, [isDirty, dirtyRef]);
  useEffect(
    () => () => {
      dirtyRef.current = false;
    },
    [dirtyRef]
  );

  useEffect(() => {
    if (!customerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (customerBoxRef.current && !customerBoxRef.current.contains(e.target as Node)) setCustomerOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [customerOpen]);

  const customerMatches = useMemo(() => {
    const q = customerName.trim().toLowerCase();
    const base = q
      ? customers.filter(
          (c) =>
            (c.name || '').toLowerCase().includes(q) ||
            (c.phone || '').includes(q) ||
            (c.city || '').toLowerCase().includes(q)
        )
      : customers;
    return base.slice(0, 6);
  }, [customers, customerName]);

  const evaluated = rows.map((r) => {
    const item = itemById.get(r.itemId) || null;
    const qty = Number(r.quantity);
    const rate = Number(r.rate);
    const amount = calcLine({ quantity: qty || 0, rate: rate || 0, discountPct: r.discountPct }).amount;
    return { row: r, item, qty, rate, amount };
  });
  const total = round2(evaluated.reduce((a, e) => a + e.amount, 0));

  const validation = useMemo(() => {
    if (!customerName.trim()) return { ok: false, msg: 'Enter the customer name' };
    if (rows.length === 0) return { ok: false, msg: 'Add at least one item' };
    for (const e of evaluated) {
      const name = e.item?.name || e.row.fallbackName || 'an item';
      if (!e.item) return { ok: false, msg: `${name} is no longer in inventory. Remove it.` };
      if (!(e.qty > 0)) return { ok: false, msg: `Enter a quantity for ${name}` };
      if (e.row.rate.trim() === '' || !Number.isFinite(e.rate) || e.rate < 0) {
        return { ok: false, msg: `Enter a rate for ${name}` };
      }
    }
    return { ok: true, msg: '' };
  }, [customerName, rows.length, evaluated]);

  const updateRow = (key: string, patch: Partial<FormRow>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const addItem = (it: InventoryItem) => {
    setRows((prev) => [
      ...prev,
      {
        key: makeRowKey(),
        itemId: it.id,
        fallbackName: it.name,
        fallbackUnit: it.unit,
        quantity: '1',
        rate: it.sellingPrice && it.sellingPrice > 0 ? String(it.sellingPrice) : '',
        discountPct: 0,
      },
    ]);
    setPickerOpen(false);
  };

  const pickCustomer = (c: CustomerAccount) => {
    setCustomerName(c.name || '');
    setCustomerPhone(c.phone || '');
    setCustomerAddress(c.address || c.city || '');
    setCustomerOpen(false);
  };

  const handleSave = async () => {
    if (!validation.ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const lines: QuotationLine[] = evaluated.map((e) => ({
        itemId: e.item!.id,
        itemName: e.item!.name,
        sku: e.item!.sku || undefined,
        unit: e.item!.unit,
        quantity: e.qty,
        rate: round2(e.rate),
        discountPct: e.row.discountPct || 0,
        amount: e.amount,
      }));
      await onSave({
        customer: {
          name: customerName,
          phone: customerPhone,
          address: customerAddress,
          gstin: customerGstin || undefined,
        },
        lines,
      });
    } catch (e: any) {
      setError(e?.message || 'The quotation could not be saved.');
      setBusy(false);
    }
  };

  const usedIds = new Set(rows.map((r) => r.itemId));

  return (
    <div className="max-w-3xl mx-auto space-y-3 pb-56">
      <BackTitle
        title={editing ? `Edit ${editing.quoteNumber}` : 'New Quotation'}
        subtitle={copyFrom ? `Copy of ${copyFrom.quoteNumber}` : undefined}
        onBack={onBack}
        right={
          !editing ? (
            <span className="font-mono text-xs font-bold text-slate-500 shrink-0" title="Number it will get">
              {numberPreview}
            </span>
          ) : null
        }
      />

      {/* Customer */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 shadow-2xs">
        <div className="relative" ref={customerBoxRef}>
          <label
            htmlFor="quote-customer"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Customer *
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="quote-customer"
              type="text"
              autoComplete="off"
              value={customerName}
              onFocus={() => setCustomerOpen(true)}
              onChange={(e) => {
                setCustomerName(e.target.value);
                setCustomerOpen(true);
              }}
              placeholder="Search customer or type new name…"
              className="w-full pl-9 pr-9 py-2.5 text-sm rounded-xl border border-slate-300 bg-white text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
            {customerName && (
              <button
                type="button"
                aria-label="Clear customer"
                onClick={() => {
                  setCustomerName('');
                  setCustomerPhone('');
                  setCustomerAddress('');
                  setCustomerOpen(true);
                }}
                className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          {customerOpen && customerMatches.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden max-h-64 overflow-y-auto">
              {customerMatches.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => pickCustomer(c)}
                  className="w-full px-3 py-2 text-left hover:bg-purple-50/70 flex items-center gap-2.5 border-b border-slate-100 last:border-b-0 cursor-pointer"
                >
                  <span className="w-8 h-8 rounded-full bg-indigo-50 border border-indigo-100 text-indigo-700 text-[10px] font-black flex items-center justify-center shrink-0">
                    {initials(c.name)}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-bold text-slate-900 truncate">{c.name}</span>
                    <span className="block text-[11px] text-slate-500 truncate">
                      {[c.city, c.phone].filter(Boolean).join(' · ') || 'No phone'}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="tel"
            inputMode="tel"
            value={customerPhone}
            onChange={(e) => setCustomerPhone(e.target.value)}
            placeholder="Mobile no."
            aria-label="Mobile number"
            className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-500"
          />
          <input
            type="text"
            value={customerAddress}
            onChange={(e) => setCustomerAddress(e.target.value)}
            placeholder="City / address"
            aria-label="City or address"
            className="w-full px-3 py-2 text-sm rounded-xl border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-500"
          />
        </div>
      </div>

      {/* Items */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/70">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Items ({rows.length})</h3>
        </div>
        <table className="w-full table-fixed text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <th className="py-2 pl-3 pr-1">Item</th>
              <th className="py-2 px-1 text-right w-[56px] sm:w-[72px]">Qty</th>
              <th className="py-2 px-1 text-right w-[70px] sm:w-[90px]">Rate</th>
              <th className="py-2 px-1 text-right w-[70px] sm:w-[96px]">Amount</th>
              <th className="py-2 pr-2 w-[30px]" aria-label="Remove" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {evaluated.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-xs text-slate-500 px-4">
                  No items yet. Tap ＋ Add item below.
                </td>
              </tr>
            ) : (
              evaluated.map((e) => (
                <tr key={e.row.key}>
                  <td className="py-2 pl-3 pr-1 align-middle">
                    <div className={`font-bold truncate ${e.item ? 'text-slate-900' : 'text-rose-600'}`}>
                      {e.item?.name || e.row.fallbackName}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">
                      {e.item ? `${e.item.unit} · stock ${getItemQuantity(e.item)}` : 'Not in inventory'}
                    </div>
                  </td>
                  <td className="py-2 px-1 align-middle">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={e.row.quantity}
                      onChange={(ev) => updateRow(e.row.key, { quantity: ev.target.value.replace(/[^\d.]/g, '') })}
                      aria-label={`Quantity for ${e.item?.name || e.row.fallbackName}`}
                      className="w-full px-1.5 py-1.5 text-right text-xs font-mono font-bold rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </td>
                  <td className="py-2 px-1 align-middle">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={e.row.rate}
                      onChange={(ev) => updateRow(e.row.key, { rate: ev.target.value.replace(/[^\d.]/g, '') })}
                      placeholder="0"
                      aria-label={`Rate for ${e.item?.name || e.row.fallbackName}`}
                      className="w-full px-1.5 py-1.5 text-right text-xs font-mono font-bold rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </td>
                  <td className="py-2 px-1 text-right align-middle font-mono tabular-nums font-bold text-slate-900">
                    {fmtMoney(e.amount)}
                  </td>
                  <td className="py-2 pr-2 align-middle text-right">
                    <button
                      type="button"
                      onClick={() => setRows((prev) => prev.filter((r) => r.key !== e.row.key))}
                      aria-label={`Remove ${e.item?.name || e.row.fallbackName}`}
                      className="w-7 h-7 rounded-lg text-rose-600 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="w-full py-3 px-3.5 border-t border-slate-200 bg-slate-50/50 hover:bg-purple-50/60 text-purple-700 font-semibold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add item</span>
        </button>
      </div>

      <ErrorNote message={error} />

      {/* Sticky bottom bar */}
      <div
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        className="fixed bottom-0 left-0 right-0 lg:left-72 z-30 bg-white/95 backdrop-blur-sm border-t border-slate-200 px-4 py-3 shadow-lg"
      >
        <div className="max-w-3xl mx-auto space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Total</span>
            <span className="text-lg sm:text-xl font-black font-mono tabular-nums text-slate-900">{fmtMoney(total)}</span>
          </div>
          <p className="text-[11px] text-slate-500">No stock or khata change until it becomes a sale.</p>
          <button
            type="button"
            onClick={handleSave}
            disabled={!validation.ok || busy}
            className="w-full py-3 px-4 rounded-xl text-sm font-bold text-white bg-purple-600 hover:bg-purple-700 transition shadow-sm cursor-pointer active:scale-99 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {busy ? 'Saving…' : !validation.ok ? validation.msg : editing ? 'Save changes' : 'Save quotation'}
            </span>
          </button>
        </div>
      </div>

      <ProductPicker
        open={pickerOpen}
        items={items}
        excludeIds={usedIds}
        onClose={() => setPickerOpen(false)}
        onPick={addItem}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Product picker
// ---------------------------------------------------------------------------
const ProductPicker: React.FC<{
  open: boolean;
  items: InventoryItem[];
  excludeIds: Set<string>;
  onClose: () => void;
  onPick: (it: InventoryItem) => void;
}> = ({ open, items, excludeIds, onClose, onPick }) => {
  const [search, setSearch] = useState('');
  useBackClose(open, onClose);
  useEffect(() => {
    if (open) setSearch('');
  }, [open]);

  const results = useMemo(() => {
    const q = search.trim().toLowerCase();
    const clean = q.replace(/[^a-z0-9]/g, '');
    return items
      .filter((it) => !excludeIds.has(it.id))
      .filter((it) => {
        if (!q) return true;
        const name = (it.name || '').toLowerCase();
        const sku = (it.sku || '').toLowerCase();
        return (
          name.includes(q) ||
          sku.includes(q) ||
          (clean !== '' && (name.replace(/[^a-z0-9]/g, '').includes(clean) || sku.replace(/[^a-z0-9]/g, '').includes(clean)))
        );
      })
      .sort((a, b) => {
        const fa = a.type === 'finished_good' ? 0 : 1;
        const fb = b.type === 'finished_good' ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return (a.name || '').localeCompare(b.name || '');
      })
      .slice(0, 80);
  }, [items, excludeIds, search]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 flex flex-col max-h-[82vh] overflow-hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900">Choose product</h3>
            <p className="text-[11px] text-slate-500">Search by product name or SKU</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close product picker"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-3 border-b border-slate-100 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or SKU…"
              aria-label="Search products"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {results.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">No matching items found.</div>
          ) : (
            results.map((it) => {
              const stock = getItemQuantity(it);
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => onPick(it)}
                  className="w-full px-4 py-2.5 text-left flex items-center gap-3 hover:bg-purple-50/70 transition cursor-pointer"
                >
                  {it.photoThumb ? (
                    <img
                      src={it.photoThumb}
                      alt=""
                      className="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0 bg-white"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                      <Package className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs sm:text-sm font-semibold text-slate-900 truncate">{it.name}</div>
                    <div className="text-[11px] text-slate-500 flex items-center gap-2">
                      {it.sku && <span className="font-mono">{it.sku}</span>}
                      <span>
                        stock{' '}
                        <b className={stock <= 0 ? 'text-rose-600' : 'text-slate-700'}>
                          {stock} {it.unit}
                        </b>
                      </span>
                      {it.sellingPrice && it.sellingPrice > 0 ? (
                        <span className="font-mono text-slate-600">{fmtMoney(it.sellingPrice)}</span>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
