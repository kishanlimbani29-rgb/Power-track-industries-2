import React, { useMemo, useState } from 'react';
import {
  ShoppingBag,
  Plus,
  Search,
  Wallet,
  Undo2,
  Truck,
  XCircle,
  Trash2,
  FileSpreadsheet,
  Eye,
  AlertTriangle,
  PackageCheck,
  Pencil,
  ChevronRight,
  FileText,
  MoreVertical,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { mirrorPaymentsToCashBank, syncCashEntryFromPayment } from '../../hooks/useCashBank';
import { CashAccountSelect } from '../cashbank/CashAccountSelect';
import { useInventory } from '../../context/InventoryContext';
import { useTrade, PurchaseLineInput } from '../../context/TradeContext';
import { customerNameKey } from './customerKhata';
import { MakePaymentsPage } from './MakePaymentsPage';
import { PartyInfo, PaymentEntry, PaymentMode, Purchase, PurchaseReturn } from '../../types/inventory';
import { getItemQuantity } from '../../utils/itemResolver';
import { newId, calcLine, formatINR, formatINRShort, GST_RATES, moneyPosition, round2, sumLines, todayISODate, weightedAverageCost } from '../../utils/tradeMath';
import { purchaseOrderPdf, purchaseReturnPdf, purchaseFileName, purchaseTitle, supplierStatementPdf, SupplierStatementRow } from '../../utils/tradeDocuments';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { downloadExcelFile } from '../../utils/fileDownload';
import { formatShortDate } from '../../utils/numberFormat';
import { canChangeEntry, formatLockReason } from '../../utils/changeWindow';
import {
  Chip,
  ConfirmDialog,
  ErrorBox,
  Field,
  InfoBox,
  inputCls,
  qtyInputCls,
  LoadMore,
  PartyFields,
  PaymentSheet,
  PdfButtons,
  PrimaryButton,
  Sheet,
  SmallButton,
  Totals,
  Tone,
  useToast,
  fmtDate,
  fmtDateTime,
  OpeningBalanceField,
} from './TradeUI';

const STATUS: Record<Purchase['status'], { label: string; tone: Tone }> = {
  ordered: { label: 'Ordered', tone: 'indigo' },
  partly_received: { label: 'Partly received', tone: 'sky' },
  received: { label: 'Received', tone: 'emerald' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
};
const PAY: Record<string, { label: string; tone: Tone }> = {
  unpaid: { label: 'Unpaid', tone: 'rose' },
  partly_paid: { label: 'Partly paid', tone: 'amber' },
  paid: { label: 'Paid', tone: 'emerald' },
  refund_due: { label: 'Refund due', tone: 'amber' },
};
type PurchaseTab = 'orders' | 'suppliers';
type Filter = 'all' | 'open' | 'late' | 'unpaid' | 'received' | 'cancelled' | 'returns';

type PurchaseFeedEntry =
  | { type: 'po'; data: Purchase; timestamp: string; dayKey: string }
  | { type: 'return'; data: PurchaseReturn; timestamp: string; dayKey: string };

interface SupplierSummary {
  key: string;
  purchaseIds: string[];
  name: string;
  phone: string;
  poCount: number;
  totalBought: number;
  balanceToPay: number;
  billsToPay: number;
  openingDue: number; // + supplier owes you (Db), − you owe the supplier (Cr)
  savedId?: string;
  address: string;
  gstin: string;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const toLocalDayKey = (iso?: string): string => {
  if (!iso) return todayISODate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return todayISODate();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const shiftDayKey = (daysOffset: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatDayHeading = (dayKey: string, todayKey: string, yesterdayKey: string): string => {
  if (dayKey === todayKey) return 'Today';
  if (dayKey === yesterdayKey) return 'Yesterday';
  const d = new Date(`${dayKey}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dayKey;
  return `${WEEKDAYS[d.getDay()]}, ${formatShortDate(d, true)}`;
};

const isPoLate = (p: Purchase, todayKey: string): boolean =>
  (p.status === 'ordered' || p.status === 'partly_received') &&
  Boolean(p.expectedDate) &&
  toLocalDayKey(p.expectedDate) < todayKey;

// Purchase list rows: Bill no. · Supplier · Amount (same look as the Sales list)
const PO_ROW_GRID: React.CSSProperties = { gridTemplateColumns: '52px minmax(0, 1fr) auto' };
const CLAMP_2_LINES: React.CSSProperties = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
};
const fmtMoney = (n: number): string => formatINR(n, Math.abs(n % 1) > 0.0001);

// Supplier's own bill no. (typed on the purchase), or '' if none.
const poBillNo = (p: Purchase): string =>
  ((p.receipts || []).find((r) => r.billNumber && String(r.billNumber).trim())?.billNumber || '').toString().trim();

// Day a purchase belongs to in the list: its bill date, else the day it was entered.
const poDayKey = (p: Purchase): string => {
  const bd = (p.receipts || []).find((r) => r.billDate)?.billDate;
  return bd ? toLocalDayKey(bd) : toLocalDayKey(p.createdAt);
};

// Newest day first, then newest entry first inside a day.
const cmpFeed = (a: { dayKey: string; timestamp: string }, b: { dayKey: string; timestamp: string }): number =>
  a.dayKey !== b.dayKey
    ? a.dayKey < b.dayKey
      ? 1
      : -1
    : (new Date(b.timestamp).getTime() || 0) - (new Date(a.timestamp).getTime() || 0);

const normPhoneDigits = (phone?: string): string => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
};

export const PurchaseView: React.FC<{ mode?: 'bills' | 'suppliers' }> = ({ mode = 'bills' }) => {
  const { permissions, realUserUid, realUserName, role } = useAuth();
  const { showActionToast } = useInventory();
  const trade = useTrade();
  const { purchases, purchaseReturns } = trade;
  const toast = useToast();
  const showPrices = permissions.canViewCostPerUnit;

  // Purchase page shows bills; the Suppliers page (side menu) shows suppliers
  const activeTab: PurchaseTab = mode === 'suppliers' ? 'suppliers' : 'orders';
  const [supplierKey, setSupplierKey] = useState<string | null>(null);
  const [payPageOpen, setPayPageOpen] = useState(false);
  const [supSearch, setSupSearch] = useState('');
  const [savedPrompt, setSavedPrompt] = useState<{ id: string; supplier: string; total: number; warning?: string } | null>(null);
  const [editSupplierOpen, setEditSupplierOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [newOpen, setNewOpen] = useState<null | 'blank' | 'lowstock'>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [returnDetail, setReturnDetail] = useState<PurchaseReturn | null>(null);
  const [receiveFor, setReceiveFor] = useState<Purchase | null>(null);
  const [payFor, setPayFor] = useState<{ po: Purchase; kind: 'payment' | 'refund' } | null>(null);
  const [returnFor, setReturnFor] = useState<Purchase | null>(null);
  const [cancelFor, setCancelFor] = useState<Purchase | null>(null);
  const [editFor, setEditFor] = useState<Purchase | null>(null);
  const [deleteFor, setDeleteFor] = useState<Purchase | null>(null);
  const [editReturnFor, setEditReturnFor] = useState<{ r: PurchaseReturn; po: Purchase } | null>(null);
  const [deleteReturnFor, setDeleteReturnFor] = useState<PurchaseReturn | null>(null);

  const detail = purchases.find((p) => p.id === detailId) || null;
  const todayKey = todayISODate();
  const yesterdayKey = shiftDayKey(-1);
  const thirtyDaysAgoKey = shiftDayKey(-29);

  const stats = useMemo(() => {
    const live = purchases.filter((p) => p.status !== 'cancelled');
    const open = live.filter((p) => p.status === 'ordered' || p.status === 'partly_received');
    const pendingLines = open.reduce(
      (a, p) => a + p.lines.filter((l) => ((p.receivedQty || {})[l.itemId] || 0) < l.quantity).length,
      0
    );
    const total30d = round2(
      live
        .filter((p) => toLocalDayKey(p.createdAt) >= thirtyDaysAgoKey)
        .reduce((a, p) => a + (p.grandTotal || 0), 0)
    );
    return {
      open: open.length,
      total30d,
      pendingLines,
      payable: round2(live.reduce((a, p) => a + Math.max(0, moneyPosition(p).balance), 0)),
    };
  }, [purchases, thirtyDaysAgoKey]);

  const q = search.trim().toLowerCase();

  const lateCount = useMemo(
    () => purchases.filter((p) => isPoLate(p, todayKey)).length,
    [purchases, todayKey]
  );

  const filtered = useMemo(
    () =>
      purchases.filter((p) => {
        if (filter === 'open' && !(p.status === 'ordered' || p.status === 'partly_received')) return false;
        if (filter === 'late' && !isPoLate(p, todayKey)) return false;
        if (filter === 'unpaid' && (p.status === 'cancelled' || moneyPosition(p).balance <= 0.009)) return false;
        if (filter === 'received' && p.status !== 'received') return false;
        if (filter === 'cancelled' && p.status !== 'cancelled') return false;
        if (!q) return true;
        return (
          p.poNumber.toLowerCase().includes(q) ||
          poBillNo(p).toLowerCase().includes(q) ||
          p.supplier.name.toLowerCase().includes(q) ||
          (p.supplier.phone || '').toLowerCase().includes(q) ||
          p.lines.some((l) => l.itemName.toLowerCase().includes(q))
        );
      }),
    [purchases, filter, q, todayKey]
  );

  const filteredReturns = useMemo(
    () =>
      purchaseReturns.filter(
        (r) =>
          !q ||
          r.returnNumber.toLowerCase().includes(q) ||
          r.poNumber.toLowerCase().includes(q) ||
          r.supplierName.toLowerCase().includes(q) ||
          r.lines.some((l) => l.itemName.toLowerCase().includes(q))
      ),
    [purchaseReturns, q]
  );

  const feedItems = useMemo<PurchaseFeedEntry[]>(() => {
    if (filter === 'returns') {
      return [...filteredReturns]
        .map((r) => {
          const ts = r.createdAt || r.date || '';
          return {
            type: 'return' as const,
            data: r,
            timestamp: ts,
            dayKey: toLocalDayKey(r.createdAt || r.date),
          };
        })
        .sort((a, b) => (new Date(b.timestamp).getTime() || 0) - (new Date(a.timestamp).getTime() || 0));
    }
    if (filter === 'all') {
      const poEntries: PurchaseFeedEntry[] = filtered.map((p) => ({
        type: 'po',
        data: p,
        timestamp: p.createdAt,
        dayKey: poDayKey(p),
      }));
      const returnEntries: PurchaseFeedEntry[] = filteredReturns.map((r) => {
        const ts = r.createdAt || r.date || '';
        return {
          type: 'return',
          data: r,
          timestamp: ts,
          dayKey: toLocalDayKey(r.createdAt || r.date),
        };
      });
      return [...poEntries, ...returnEntries].sort(cmpFeed);
    }
    return [...filtered]
      .map((p) => ({
        type: 'po' as const,
        data: p,
        timestamp: p.createdAt,
        dayKey: poDayKey(p),
      }))
      .sort(cmpFeed);
  }, [filter, filtered, filteredReturns]);

  // Day-grouped feed for the Daily Purchase Register
  const dayGroups = useMemo(() => {
    const groups: {
      dayKey: string;
      label: string;
      entries: PurchaseFeedEntry[];
      poCount: number;
      returnCount: number;
      dayTotal: number;
      dayDue: number;
    }[] = [];
    const byKey = new Map<string, (typeof groups)[number]>();

    for (const entry of feedItems) {
      let grp = byKey.get(entry.dayKey);
      if (!grp) {
        grp = {
          dayKey: entry.dayKey,
          label: formatDayHeading(entry.dayKey, todayKey, yesterdayKey),
          entries: [],
          poCount: 0,
          returnCount: 0,
          dayTotal: 0,
          dayDue: 0,
        };
        byKey.set(entry.dayKey, grp);
        groups.push(grp);
      }
      grp.entries.push(entry);
      if (entry.type === 'po') {
        if (entry.data.status !== 'cancelled') {
          grp.poCount += 1;
          grp.dayTotal = round2(grp.dayTotal + (entry.data.grandTotal || 0));
          grp.dayDue = round2(grp.dayDue + Math.max(0, moneyPosition(entry.data).balance));
        }
      } else {
        grp.returnCount += 1;
      }
    }
    return groups;
  }, [feedItems, todayKey, yesterdayKey]);

  // Totals for the bills shown in the list
  const listTotals = useMemo(() => {
    let total = 0;
    let paid = 0;
    let due = 0;
    let returns = 0;
    let bills = 0;
    for (const e of feedItems) {
      if (e.type === 'return') {
        returns += e.data.total || 0;
        continue;
      }
      if (e.data.status === 'cancelled') continue;
      const pos = moneyPosition(e.data);
      bills += 1;
      total += e.data.grandTotal || 0;
      paid += Math.max(0, pos.netPaid);
      due += Math.max(0, pos.balance);
    }
    return { total: round2(total), paid: round2(paid), due: round2(due), returns: round2(returns), bills };
  }, [feedItems]);

  // Suppliers derived from non-cancelled purchases grouped by supplier phone (or name if no phone)
  const supplierList = useMemo<SupplierSummary[]>(() => {
    const map = new Map<string, SupplierSummary>();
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
          openingDue: 0,
          address: '',
          gstin: '',
        };
        map.set(key, entry);
      } else {
        if (!entry.phone && p.supplier.phone?.trim()) {
          entry.phone = p.supplier.phone.trim();
        }
      }
      entry.poCount += 1;
      entry.purchaseIds.push(p.id);
      entry.totalBought = round2(entry.totalBought + (p.grandTotal || 0));
      entry.billsToPay = round2(entry.billsToPay + Math.max(0, pos.balance));
    }

    // Saved suppliers: details and opening balance (also suppliers with no bill yet)
    const used = new Set<string>();
    for (const e of map.values()) {
      const ek = customerNameKey(e.name);
      const sv = (trade.savedSuppliers || []).find((x) => x.nameKey === ek);
      if (sv) {
        used.add(sv.id);
        e.savedId = sv.id;
        e.openingDue = sv.openingDue || 0;
        e.address = sv.address || '';
        e.gstin = sv.gstin || '';
        if (sv.phone) e.phone = sv.phone;
      }
    }
    for (const sv of trade.savedSuppliers || []) {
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
        openingDue: sv.openingDue || 0,
        savedId: sv.id,
        address: sv.address || '',
        gstin: sv.gstin || '',
      });
    }
    for (const e of map.values()) e.balanceToPay = round2(e.billsToPay - e.openingDue);

    return Array.from(map.values()).sort(
      (a, b) =>
        b.balanceToPay - a.balanceToPay ||
        b.totalBought - a.totalBought ||
        a.name.localeCompare(b.name)
    );
  }, [purchases, trade.savedSuppliers]);

  const exportExcel = () => {
    downloadExcelFile(
      filtered.map((p) => {
        const pos = moneyPosition(p);
        const row: Record<string, any> = {
          'PO No.': p.poNumber,
          Date: fmtDate(p.createdAt),
          Supplier: p.supplier.name,
          Phone: p.supplier.phone || '',
          Items: p.lines.map((l) => `${l.itemName} ${(p.receivedQty || {})[l.itemId] || 0}/${l.quantity}`).join(', '),
          Status: STATUS[p.status].label,
        };
        if (showPrices) {
          row['Total (₹)'] = p.grandTotal;
          row['Returns (₹)'] = p.returnsTotal || 0;
          row['Paid (₹)'] = pos.netPaid;
          row['Payable (₹)'] = pos.balance;
          row.Payment = PAY[pos.status].label;
        }
        return row;
      }),
      `powertrack_purchases_${todayISODate()}`,
      'Purchases'
    );
  };

  // Edit / delete a saved purchase: say why up front instead of failing after the tap
  const hasReceived = (p: Purchase) => Object.values(p.receivedQty || {}).some((x) => Number(x) > 0);
  const lockReason = (p: Purchase): string | null => {
    if (!(p.receipts || []).length && !hasReceived(p)) return null;
    const c = canChangeEntry(
      { createdByUid: p.createdBy, createdByName: p.createdByName, createdAt: p.createdAt },
      realUserUid,
      permissions,
      role
    );
    return c.allowed ? null : formatLockReason(c.reason);
  };
  const openEdit = (p: Purchase) => {
    const locked = lockReason(p);
    if (locked) return toast.show('Cannot edit', locked, true);
    setEditFor(p);
  };
  const openDelete = (p: Purchase) => {
    const locked = lockReason(p);
    if (locked) return toast.show('Cannot delete', locked, true);
    if (
      (p.returnsTotal || 0) > 0 ||
      Object.values(p.returnedQty || {}).some((x) => Number(x) > 0) ||
      purchaseReturns.some((r) => r.purchaseId === p.id)
    ) {
      return toast.show('Delete the return first', `${p.poNumber} has a purchase return. Delete the return, then delete the purchase.`, true);
    }
    if ((p.amountPaid || 0) > 0) {
      return toast.show('Cannot delete', `${formatINR(p.amountPaid)} is paid on ${p.poNumber}, so it can't be deleted. You can edit it instead.`, true);
    }
    setDeleteFor(p);
  };
  const deleteMessage = (p: Purchase | null): string => {
    if (!p) return '';
    const back = p.lines
      .map((l) => ({ l, q: Number((p.receivedQty || {})[l.itemId]) || 0 }))
      .filter((x) => x.q > 0)
      .map((x) => `${x.l.itemName} −${x.q} ${x.l.unit}`);
    return back.length
      ? `This removes the purchase and takes its goods back out of stock: ${back.join(', ')}. This can't be undone.`
      : "This removes the order. Nothing was received, so stock doesn't change. This can't be undone.";
  };

  const actions = (p: Purchase, inDetail = false) => {
    const pos = moneyPosition(p);
    const open = p.status === 'ordered' || p.status === 'partly_received';
    return (
      <div className="flex flex-wrap gap-2">
        {!inDetail && (
          <SmallButton icon={Eye} onClick={() => setDetailId(p.id)}>
            Details
          </SmallButton>
        )}
        {permissions.canReceivePurchase && open && (
          <SmallButton tone="sky" icon={Truck} onClick={() => setReceiveFor(p)}>
            Receive
          </SmallButton>
        )}
        <PdfButtons build={() => purchaseOrderPdf(p, showPrices)} fileName={purchaseFileName(p)} title={purchaseTitle(p)} onError={(m) => toast.show('PDF failed', m, true)} />
        {showPrices && permissions.canRecordPurchasePayments && p.status !== 'cancelled' && pos.balance > 0.009 && (
          <SmallButton tone="emerald" icon={Wallet} onClick={() => setPayFor({ po: p, kind: 'payment' })}>
            Payment
          </SmallButton>
        )}
        {showPrices && permissions.canRecordPurchasePayments && p.status !== 'cancelled' && pos.balance < -0.009 && (
          <SmallButton tone="amber" icon={Wallet} onClick={() => setPayFor({ po: p, kind: 'refund' })}>
            Refund Received
          </SmallButton>
        )}
        {permissions.canEditPurchase && ((p.status === 'ordered' && (p.receipts || []).length === 0) || p.status === 'received') && (
          <SmallButton tone="indigo" icon={Pencil} onClick={() => openEdit(p)}>
            Edit
          </SmallButton>
        )}
        {permissions.canCreatePurchaseReturn && (p.status === 'partly_received' || p.status === 'received') && p.returnStatus !== 'fully_returned' && (
          <SmallButton tone="amber" icon={Undo2} onClick={() => setReturnFor(p)}>
            Return
          </SmallButton>
        )}
        {permissions.canCreatePurchase && p.status === 'ordered' && (p.receipts || []).length === 0 && !(p.amountPaid > 0) && (
          <SmallButton tone="rose" icon={XCircle} onClick={() => setCancelFor(p)}>
            Cancel
          </SmallButton>
        )}
        {permissions.canDeletePurchase && (
          <SmallButton tone="rose" icon={Trash2} onClick={() => openDelete(p)}>
            Delete
          </SmallButton>
        )}
      </div>
    );
  };

  // Items of the ⋮ menu on the bill screen (same rules as the buttons they replace)
  const poMenu = (p: Purchase): PoMenuItem[] => {
    const items: PoMenuItem[] = [];
    if (permissions.canEditPurchase && ((p.status === 'ordered' && (p.receipts || []).length === 0) || p.status === 'received')) {
      items.push({ label: 'Edit', tone: 'indigo', onClick: () => openEdit(p) });
    }
    if (permissions.canCreatePurchaseReturn && (p.status === 'partly_received' || p.status === 'received') && p.returnStatus !== 'fully_returned') {
      items.push({ label: 'Return', tone: 'amber', onClick: () => setReturnFor(p) });
    }
    if (permissions.canCreatePurchase && p.status === 'ordered' && (p.receipts || []).length === 0 && !(p.amountPaid > 0)) {
      items.push({ label: 'Cancel order', tone: 'rose', onClick: () => setCancelFor(p) });
    }
    if (permissions.canDeletePurchase) {
      items.push({ label: 'Delete', tone: 'rose', onClick: () => openDelete(p) });
    }
    return items;
  };

  const selectedSupplier = activeTab === 'suppliers' && supplierKey ? supplierList.find((s) => s.key === supplierKey) || null : null;

  if (newOpen) {
    return (
      <NewPurchasePage
        lowStock={newOpen === 'lowstock'}
        initialSupplier={selectedSupplier ? { name: selectedSupplier.name, phone: selectedSupplier.phone, gstin: '', address: '' } : undefined}
        supplierList={supplierList}
        purchases={purchases}
        showPrices={showPrices}
        onClose={() => setNewOpen(null)}
        onSaved={(po, warning) => setSavedPrompt({ id: po.id, supplier: po.supplier.name, total: po.grandTotal, warning })}
      />
    );
  }

  return (
    <div className="space-y-3.5 max-w-[900px] mx-auto pb-28 overflow-x-clip">
      {selectedSupplier ? (
        <SupplierAccountPage
          supplier={selectedSupplier}
          purchases={purchases.filter((p) => selectedSupplier.purchaseIds.includes(p.id))}
          returns={purchaseReturns.filter((r) => selectedSupplier.purchaseIds.includes(r.purchaseId))}
          showPrices={showPrices}
          canPay={permissions.canRecordPurchasePayments}
          canCreate={permissions.canCreatePurchase}
          onBack={() => setSupplierKey(null)}
          onOpenBill={(id) => setDetailId(id)}
          onPay={() => setPayPageOpen(true)}
          onNewPurchase={() => setNewOpen('blank')}
          onEdit={permissions.canEditPurchase || permissions.canCreatePurchase ? () => setEditSupplierOpen(true) : undefined}
        />
      ) : (
      <>
      {trade.tradeError && <ErrorBox message={trade.tradeError} />}

      {/* ====================================================================
          3. ORDERS TAB (DAILY PURCHASE REGISTER)
      ==================================================================== */}
      {activeTab === 'orders' && (
        <div className="space-y-3">
          {/* Search */}
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-white border border-slate-200 shadow-2xs">
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search bill no., supplier or item…"
              className="flex-1 min-w-0 bg-transparent text-sm outline-none text-slate-900 placeholder:text-slate-400"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Compact bill list: Bill · Supplier · Amount, grouped by day */}
          {dayGroups.length === 0 ? (
            <Empty
              text={
                purchases.length === 0 && purchaseReturns.length === 0
                  ? 'No purchases yet.'
                  : 'No purchases match your search.'
              }
            />
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
              {/* Column headings */}
              <div
                className="grid gap-2 items-center px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold tracking-wider text-slate-500"
                style={PO_ROW_GRID}
              >
                <span>BILL</span>
                <span>SUPPLIER</span>
                {showPrices && <span className="text-right">AMOUNT</span>}
              </div>

              {dayGroups.map((grp) => {
                const countParts: string[] = [];
                if (grp.poCount > 0) {
                  countParts.push(grp.poCount + ' ' + (grp.poCount === 1 ? 'bill' : 'bills'));
                }
                if (grp.returnCount > 0) {
                  countParts.push(grp.returnCount + ' ' + (grp.returnCount === 1 ? 'return' : 'returns'));
                }

                return (
                  <div key={grp.dayKey}>
                    {/* Day header: date · count on the left, total · due on the right */}
                    <div className="px-3.5 py-1.5 bg-indigo-50 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
                      <span className="font-bold text-indigo-800">
                        {grp.label} · {countParts.join(' · ') || 'Cancelled'}
                      </span>
                      {showPrices && grp.poCount > 0 && (
                        <span className="tabular-nums text-slate-700">
                          <span className="font-bold">{fmtMoney(grp.dayTotal)}</span>
                          {grp.dayDue > 0.009 && (
                            <span className="text-rose-700 font-semibold"> · due {fmtMoney(grp.dayDue)}</span>
                          )}
                        </span>
                      )}
                    </div>

                    {/* One line per bill */}
                    <div className="divide-y divide-slate-100">
                      {grp.entries.map((entry) => {
                        if (entry.type === 'return') {
                          const r = entry.data;
                          return (
                            <button
                              key={`ret-${r.id}`}
                              type="button"
                              onClick={() => setReturnDetail(r)}
                              className="w-full text-left grid gap-2 items-center px-3.5 py-1.5 min-h-[44px] hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                              style={PO_ROW_GRID}
                            >
                              <span className="text-[11px] font-bold text-purple-700">Return</span>
                              <span className="text-sm font-semibold text-slate-900 leading-snug" style={CLAMP_2_LINES}>
                                {r.supplierName}
                              </span>
                              {showPrices && (
                                <span className="text-sm font-bold font-mono tabular-nums text-purple-700 text-right whitespace-nowrap">
                                  −{fmtMoney(r.total)}
                                </span>
                              )}
                            </button>
                          );
                        }

                        const p = entry.data;
                        const billNo = poBillNo(p);
                        const cancelled = p.status === 'cancelled';
                        const late = isPoLate(p, todayKey);
                        // Only orders whose goods have not fully arrived get a small note under the name
                        const goodsNote = cancelled
                          ? 'Cancelled'
                          : late
                          ? 'Late'
                          : p.status === 'ordered'
                          ? 'To receive'
                          : p.status === 'partly_received'
                          ? 'Part received'
                          : '';

                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setDetailId(p.id)}
                            className="w-full text-left grid gap-2 items-center px-3.5 py-1.5 min-h-[44px] hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                            style={PO_ROW_GRID}
                          >
                            <span
                              className={
                                'text-[13px] font-extrabold font-mono tabular-nums leading-tight break-all ' +
                                (billNo && !cancelled ? 'text-slate-800' : 'text-slate-400')
                              }
                            >
                              {billNo || '—'}
                            </span>
                            <span className="min-w-0">
                              <span
                                className={'block text-sm font-semibold leading-snug ' + (cancelled ? 'text-slate-400' : 'text-slate-900')}
                                style={CLAMP_2_LINES}
                              >
                                {p.supplier.name}
                              </span>
                              {goodsNote && (
                                <span
                                  className={
                                    'block text-[10px] font-bold leading-tight mt-0.5 ' +
                                    (cancelled ? 'text-slate-400' : late ? 'text-rose-600' : 'text-sky-700')
                                  }
                                >
                                  {goodsNote}
                                </span>
                              )}
                            </span>
                            {showPrices && (
                              <span
                                className={
                                  'text-sm font-bold font-mono tabular-nums text-right whitespace-nowrap ' +
                                  (cancelled ? 'text-slate-400 line-through' : 'text-slate-900')
                                }
                              >
                                {fmtMoney(p.grandTotal)}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {filter !== 'returns' && (
            <LoadMore show={trade.hasMorePurchases} onClick={trade.loadMorePurchases} />
          )}

          {/* Totals for the bills shown */}
          {showPrices && dayGroups.length > 0 && (
            <div className="bg-slate-900 text-white rounded-2xl p-3.5 shadow-sm">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Purchases</div>
                  <div className="text-xs sm:text-sm font-bold font-mono tabular-nums mt-0.5 truncate">{fmtMoney(listTotals.total)}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {listTotals.bills} {listTotals.bills === 1 ? 'bill' : 'bills'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Paid</div>
                  <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-emerald-400 mt-0.5 truncate">{fmtMoney(listTotals.paid)}</div>
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Due</div>
                  <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-rose-400 mt-0.5 truncate">{fmtMoney(listTotals.due)}</div>
                </div>
              </div>
              {listTotals.returns > 0.009 && (
                <div className="mt-2.5 pt-2 border-t border-slate-700 flex items-center justify-center gap-2 text-[11px] text-slate-400">
                  <span className="font-semibold uppercase tracking-wider">Returns</span>
                  <span className="font-mono tabular-nums font-bold text-purple-300">{fmtMoney(listTotals.returns)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          6. SUPPLIERS TAB
      ==================================================================== */}
      {activeTab === 'suppliers' && (() => {
        const canPayAll = permissions.canRecordPurchasePayments && showPrices && supplierList.some((x) => x.balanceToPay > 0.009);
        const q = supSearch.trim().toLowerCase();
        const shown = q ? supplierList.filter((x) => x.name.toLowerCase().includes(q)) : supplierList;
        const owedTotal = round2(supplierList.reduce((a, x) => a + Math.max(0, x.balanceToPay), 0));
        const lastBill = (ids: string[]) => {
          let best = '';
          for (const p of purchases) {
            if (!ids.includes(p.id) || p.status === 'cancelled') continue;
            const k = toLocalDayKey(billDateOf(p));
            if (k > best) best = k;
          }
          return best ? new Date(`${best}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
        };
        const initials = (n: string) => (n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
        return (
          <div className="space-y-2.5">
            {showPrices && supplierList.length > 0 && (
              <div className="bg-slate-900 text-white rounded-2xl px-4 py-3.5 shadow-sm flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-slate-400">You owe</div>
                  <div className="text-2xl font-black font-mono tabular-nums text-rose-400 truncate">{fmtMoney(owedTotal)}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] font-semibold text-slate-400">Suppliers</div>
                  <div className="text-lg font-black font-mono tabular-nums">{supplierList.length}</div>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-white border border-slate-200 shadow-2xs">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                value={supSearch}
                onChange={(e) => setSupSearch(e.target.value)}
                placeholder="Search supplier"
                className="flex-1 min-w-0 text-sm bg-transparent focus:outline-none text-slate-800 placeholder:text-slate-400"
              />
              {supSearch && (
                <button type="button" onClick={() => setSupSearch('')} className="text-slate-400" aria-label="Clear search">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {supplierList.length === 0 ? (
              <Empty text="No suppliers yet. Save a purchase to see suppliers here." />
            ) : shown.length === 0 ? (
              <Empty text="No supplier found." />
            ) : (
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs divide-y divide-slate-100">
                {shown.map((s) => {
                  const last = lastBill(s.purchaseIds);
                  const sub = [s.poCount > 0 ? `${s.poCount} ${s.poCount === 1 ? 'bill' : 'bills'}` : '', last ? `last ${last}` : ''].filter(Boolean).join(' · ');
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => setSupplierKey(s.key)}
                      className="w-full text-left flex items-center gap-3 px-3.5 py-3 min-h-[56px] hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                    >
                      <div className="w-10 h-10 rounded-full bg-sky-50 border border-sky-200 text-sky-700 font-bold text-[13px] flex items-center justify-center shrink-0">
                        {initials(s.name)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-semibold text-slate-900 leading-snug" style={CLAMP_2_LINES}>{s.name}</div>
                        {sub && <div className="text-xs text-slate-500 truncate">{sub}</div>}
                      </div>
                      {showPrices && (
                        <span className={'text-[15px] font-bold font-mono tabular-nums whitespace-nowrap ' + (s.balanceToPay > 0.009 ? 'text-rose-700' : 'text-slate-400')}>
                          {s.balanceToPay > 0.009 ? fmtMoney(s.balanceToPay) : '—'}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {canPayAll && (
              <div
                className="fixed left-0 right-0 lg:left-64 bottom-0 z-30 bg-white border-t border-slate-200 shadow-[0_-6px_16px_rgba(0,0,0,0.06)] px-3 pt-2.5"
                style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
              >
                <div className="max-w-[900px] mx-auto">
                  <button
                    type="button"
                    onClick={() => setPayPageOpen(true)}
                    className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-extrabold"
                  >
                    ₹ Make payments
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      </>
      )}

      {/* 5. FLOATING "+ New PO" BUTTON (bottom-right, above summary bar) */}
      {permissions.canCreatePurchase && activeTab === 'orders' && (
        <button
          type="button"
          onClick={() => setNewOpen('blank')}
          style={{ bottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
          className="fixed right-4 z-30 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-lg cursor-pointer active:scale-95 transition"
        >
          <Plus className="w-4 h-4" />
          <span>New purchase</span>
        </button>
      )}

      {/* Existing Modals / Sheets */}
      {detail && (
        <PurchaseDetailPage
          po={detail}
          returns={purchaseReturns.filter((r) => r.purchaseId === detail.id)}
          showPrices={showPrices}
          supplierDue={supplierList.find((x) => x.purchaseIds.includes(detail.id))?.balanceToPay ?? null}
          pdf={
            <PdfButtons
              iconOnly
              build={() => purchaseOrderPdf(detail, showPrices)}
              fileName={purchaseFileName(detail)}
              title={purchaseTitle(detail)}
              onError={(m) => toast.show('PDF failed', m, true)}
            />
          }
          menuItems={poMenu(detail)}
          onReceive={
            permissions.canReceivePurchase && (detail.status === 'ordered' || detail.status === 'partly_received')
              ? () => setReceiveFor(detail)
              : undefined
          }
          onPay={
            showPrices && permissions.canRecordPurchasePayments && detail.status !== 'cancelled' && moneyPosition(detail).balance > 0.009
              ? () => setPayFor({ po: detail, kind: 'payment' })
              : undefined
          }
          onRefund={
            showPrices && permissions.canRecordPurchasePayments && detail.status !== 'cancelled' && moneyPosition(detail).balance < -0.009
              ? () => setPayFor({ po: detail, kind: 'refund' })
              : undefined
          }
          onClose={() => setDetailId(null)}
        />
      )}
      {editSupplierOpen && selectedSupplier && (
        <EditSupplierSheet
          supplier={selectedSupplier}
          onClose={() => setEditSupplierOpen(false)}
          onSaved={() => showActionToast('Supplier saved', selectedSupplier.name, 'success')}
        />
      )}
      {savedPrompt && (
        <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl">
            <div className="text-center">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-2xl text-emerald-600">✓</div>
              <div className="text-lg font-bold text-slate-900">Purchase saved</div>
              <div className="mt-1 text-sm text-slate-500">
                {savedPrompt.supplier || 'Supplier'} · {fmtMoney(savedPrompt.total)}
              </div>
              {savedPrompt.warning && <div className="mt-2 text-xs font-semibold text-amber-700">{savedPrompt.warning}</div>}
            </div>
            <div className="mt-5 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setSavedPrompt(null);
                  setNewOpen('blank');
                }}
                className="w-full rounded-2xl bg-sky-600 py-3.5 text-base font-bold text-white active:scale-[0.98]"
              >
                + Add another purchase
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = savedPrompt.id;
                  setSavedPrompt(null);
                  setDetailId(id);
                }}
                className="w-full rounded-2xl border border-slate-200 bg-white py-3.5 text-base font-semibold text-slate-700 active:scale-[0.98]"
              >
                Done · view bill
              </button>
            </div>
          </div>
        </div>
      )}
      {payPageOpen && (
        <MakePaymentsPage
          suppliers={supplierList}
          purchases={purchases}
          initialKey={selectedSupplier?.key}
          onBack={() => setPayPageOpen(false)}
          onSaved={(n, tot) => showActionToast('Payments saved', `${n} ${n === 1 ? 'supplier' : 'suppliers'} · ${formatINR(tot, false)}`, 'success')}
        />
      )}
      {receiveFor && <ReceiveSheet po={receiveFor} showPrices={showPrices} onClose={() => setReceiveFor(null)} onSaved={() => {}} />}
      {returnFor && <PurchaseReturnSheet po={returnFor} showPrices={showPrices} onClose={() => setReturnFor(null)} onSaved={() => {}} />}
      {returnDetail && (
        <ReturnDetailSheet
          r={returnDetail}
          po={purchases.find((p) => p.id === returnDetail.purchaseId)}
          showPrices={showPrices}
          canEdit={permissions.canEditPurchaseReturn}
          canDelete={permissions.canDeletePurchaseReturn}
          onClose={() => setReturnDetail(null)}
          onOpenParentPo={(poId) => {
            setReturnDetail(null);
            setDetailId(poId);
          }}
          onEdit={(ret) => {
            const parentPo = purchases.find((p) => p.id === ret.purchaseId);
            if (parentPo) {
              setReturnDetail(null);
              setEditReturnFor({ r: ret, po: parentPo });
            }
          }}
          onDelete={(ret) => {
            setReturnDetail(null);
            setDeleteReturnFor(ret);
          }}
          onError={(m) => toast.show('PDF failed', m, true)}
        />
      )}

      <PaymentSheet
        open={!!payFor}
        onClose={() => setPayFor(null)}
        title={payFor?.kind === 'refund' ? `Refund · ${payFor?.po.poNumber}` : `Payment · ${payFor?.po.poNumber || ''}`}
        subtitle={payFor?.po.supplier.name || ''}
        maxAmount={payFor ? Math.abs(moneyPosition(payFor.po).balance) : 0}
        maxLabel={payFor?.kind === 'refund' ? 'Refund due from supplier' : 'Payable'}
        submitLabel={payFor?.kind === 'refund' ? 'Save Refund Received' : 'Save Payment'}
        cashBankLabel={payFor?.kind === 'refund' ? 'Refund received into' : 'Paid from'}
        onSubmit={async (p, cashAccountId) => {
          if (!payFor) return;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('No internet connection — nothing was saved. Please try again.');
          }
          const target = payFor;
          setPayFor(null);
          showActionToast('Saving…', `${formatINR(p.amount)} on ${target.po.poNumber}`, 'saving');
          const linkId = newId();
          const promise =
            target.kind === 'refund'
              ? trade.recordPurchaseRefund(target.po.id, p)
              : trade.recordPurchasePayment(target.po.id, { ...p, groupId: linkId });
          promise
            .then(async () => {
              if (cashAccountId) {
                const msg = await mirrorPaymentsToCashBank({ uid: realUserUid, name: realUserName || 'User' }, [
                  { accountId: cashAccountId, date: p.date, kind: target.kind === 'refund' ? 'in' : 'out', amount: p.amount, title: target.po.supplier.name || 'Supplier', note: target.po.poNumber, linkType: 'supplier_payment', linkId },
                ]);
                if (msg) showActionToast('Saved, but not added to Cash & Bank', msg, 'error');
              }
              showActionToast(
                target.kind === 'refund' ? 'Refund saved' : 'Payment saved',
                `${formatINR(p.amount)} on ${target.po.poNumber}`,
                'success'
              );
            })
            .catch((e: any) => {
              showActionToast('Could not save', e?.message || 'Payment could not be saved.', 'error');
            });
        }}
      />

      {editFor && (
        <EditPurchaseSheet
          po={editFor}
          onClose={() => setEditFor(null)}
          onSaved={(p) => {
            setEditFor(null);
            if (detailId === p.id) setDetailId(p.id);
          }}
        />
      )}

      <ConfirmDialog
        open={!!deleteFor}
        title={`Delete purchase ${deleteFor?.poNumber || ''}?`}
        message={deleteMessage(deleteFor)}
        confirmLabel={deleteFor && hasReceived(deleteFor) ? 'Delete & take out of stock' : 'Delete'}
        withReason
        onCancel={() => setDeleteFor(null)}
        onConfirm={async (reason) => {
          if (!deleteFor) return;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('No internet connection — nothing was saved. Please try again.');
          }
          const target = deleteFor;
          setDeleteFor(null);
          if (detailId === target.id) setDetailId(null);
          showActionToast('Saving…', `Deleting ${target.poNumber}`, 'saving');
          trade
            .deletePurchase(target.id, reason)
            .then(() => {
              showActionToast(`${target.poNumber} deleted`, hasReceived(target) ? 'Its goods were taken back out of stock.' : 'Order removed.', 'success');
            })
            .catch((e: any) => {
              showActionToast('Could not delete', e?.message || 'The purchase order could not be deleted.', 'error');
            });
        }}
      />

      <ConfirmDialog
        open={!!cancelFor}
        title={`Cancel ${cancelFor?.poNumber || ''}?`}
        message="Nothing has been received on this order. It will be marked Cancelled and stay in history."
        confirmLabel="Cancel Order"
        withReason
        onCancel={() => setCancelFor(null)}
        onConfirm={async (reason) => {
          if (!cancelFor) return;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('No internet connection — nothing was saved. Please try again.');
          }
          const target = cancelFor;
          setCancelFor(null);
          showActionToast('Saving…', `Cancelling ${target.poNumber}`, 'saving');
          trade
            .cancelPurchase(target.id, reason)
            .then(() => {
              showActionToast(`${target.poNumber} cancelled`, undefined, 'success');
            })
            .catch((e: any) => {
              showActionToast('Could not cancel', e?.message || 'The order could not be cancelled.', 'error');
            });
        }}
      />
      {editReturnFor && (
        <EditPurchaseReturnSheet
          r={editReturnFor.r}
          po={editReturnFor.po}
          showPrices={showPrices}
          onClose={() => setEditReturnFor(null)}
          onSaved={() => {
            setEditReturnFor(null);
          }}
        />
      )}

      <ConfirmDialog
        open={!!deleteReturnFor}
        title={`Delete Purchase Return ${deleteReturnFor?.returnNumber || ''}?`}
        message={`Permanently delete this purchase return (${formatINR(deleteReturnFor?.total || 0)}). Any stock that was deducted for return to supplier will be restored to inventory.`}
        confirmLabel="Delete Return & Restore Stock"
        withReason
        onCancel={() => setDeleteReturnFor(null)}
        onConfirm={async (reason) => {
          if (!deleteReturnFor) return;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('No internet connection — nothing was saved. Please try again.');
          }
          const target = deleteReturnFor;
          setDeleteReturnFor(null);
          showActionToast('Saving…', `Deleting ${target.returnNumber}`, 'saving');
          trade
            .deletePurchaseReturn(target.id, reason)
            .then(() => {
              showActionToast(`${target.returnNumber} deleted`, 'Debit note cancelled and stock restored to inventory.', 'success');
            })
            .catch((e: any) => {
              showActionToast('Could not delete return', e?.message || 'The purchase return could not be deleted.', 'error');
            });
        }}
      />
      {toast.view}
    </div>
  );
};

const Empty: React.FC<{ text: string }> = ({ text }) => (
  <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">{text}</div>
);

const ReturnDetailSheet: React.FC<{
  r: PurchaseReturn;
  po?: Purchase;
  showPrices: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onOpenParentPo: (poId: string) => void;
  onEdit?: (r: PurchaseReturn) => void;
  onDelete?: (r: PurchaseReturn) => void;
  onError: (m: string) => void;
}> = ({ r, po, showPrices, canEdit, canDelete, onClose, onOpenParentPo, onEdit, onDelete, onError }) => (
  <Sheet
    open
    onClose={onClose}
    tone="amber"
    icon={Undo2}
    title={`${r.returnNumber} · Purchase Return`}
    subtitle={`${r.supplierName} · Against ${r.poNumber}`}
  >
    <div className="flex gap-1.5 flex-wrap">
      <Chip tone="amber">Purchase Return</Chip>
      <Chip tone="slate">Against {r.poNumber}</Chip>
    </div>

    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
      {r.lines.map((l) => (
        <div key={l.itemId} className="p-3 text-xs flex justify-between gap-2">
          <div className="min-w-0">
            <div className="font-bold text-slate-800 truncate">{l.itemName}</div>
            <div className="text-slate-500">
              {l.quantity} {l.unit}
              {showPrices ? ` × ${formatINR(l.rate)}` : ''}
            </div>
          </div>
          {showPrices && <div className="font-bold text-slate-900 shrink-0">{formatINR(l.amount)}</div>}
        </div>
      ))}
    </div>

    {showPrices && <Totals rows={[{ label: 'Debit note total', value: formatINR(r.total), bold: true }]} />}

    <div className="text-xs text-slate-500">
      Reason: <b className="text-slate-800">{r.reason}</b> · {fmtDate(r.date || r.createdAt)} · by {r.createdByName || '—'}
    </div>

    <div className="flex flex-wrap gap-2 pt-1">
      {showPrices && (
        <PdfButtons build={() => purchaseReturnPdf(r, po)} fileName={`${r.returnNumber}.pdf`} title={`Debit note ${r.returnNumber}`} onError={onError} />
      )}
      {po && (
        <SmallButton icon={Eye} onClick={() => onOpenParentPo(po.id)}>
          View {po.poNumber}
        </SmallButton>
      )}
      {canEdit && onEdit && po && (
        <SmallButton tone="indigo" icon={Pencil} onClick={() => onEdit(r)}>
          Edit
        </SmallButton>
      )}
      {canDelete && onDelete && (
        <SmallButton tone="rose" icon={Trash2} onClick={() => onDelete(r)}>
          Delete
        </SmallButton>
      )}
    </div>
  </Sheet>
);

// ---------------------------------------------------------------------------
// New purchase order
// ---------------------------------------------------------------------------
interface Row {
  key: string;
  itemId: string;
  quantity: string;
  rate: string;
}
const rowKey = () => Math.random().toString(36).slice(2);

const NewPurchaseSheet: React.FC<{ lowStock: boolean; initialSupplier?: PartyInfo; onClose: () => void; onSaved: (p: Purchase) => void }> = ({ lowStock, initialSupplier, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { suppliers, createPurchase, receivePurchase } = useTrade();
  const { permissions } = useAuth();
  const [supplier, setSupplier] = useState<PartyInfo>(initialSupplier || { name: '', phone: '', gstin: '', address: '' });
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(todayISODate());
  const [rows, setRows] = useState<Row[]>(() => {
    if (lowStock) {
      const low = items.filter((i) => getItemQuantity(i) <= (i.minStock || 0) && i.type !== 'finished_good');
      if (low.length)
        return low.map((i) => ({
          key: rowKey(),
          itemId: i.id,
          quantity: String(Math.max(1, round2((i.minStock || 0) * 2 - getItemQuantity(i)))),
          rate: String(i.unitCost || ''),
        }));
    }
    return [{ key: rowKey(), itemId: '', quantity: '', rate: '' }];
  });
  const [expected, setExpected] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(lowStock && rows.every((r) => !r.itemId) ? 'No raw materials are at or below their minimum stock right now.' : null);

  const sorted = useMemo(
    () => [...items].sort((a, b) => (a.type === 'raw_material' ? 0 : 1) - (b.type === 'raw_material' ? 0 : 1) || a.name.localeCompare(b.name)),
    [items]
  );
  const computed = rows.map((r) => ({ r, item: items.find((i) => i.id === r.itemId), ...calcLine({ quantity: Number(r.quantity) || 0, rate: Number(r.rate) || 0 }) }));
  const totals = sumLines(computed.filter((c) => c.item));
  const update = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async () => {
    setError(null);
    if (!supplier.name.trim()) return setError('Enter the supplier name.');
    const filled = rows.filter((r) => r.itemId);
    if (!filled.length) return setError('Add at least one item.');
    if (filled.some((r) => !(Number(r.quantity) > 0))) return setError('Enter a quantity on every item row.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    const lines: PurchaseLineInput[] = filled.map((r) => ({ itemId: r.itemId, quantity: Number(r.quantity), rate: Number(r.rate) || 0, gstPct: 0 }));
    setBusy(false);
    showActionToast('Saving…', `Purchase from ${supplier.name.trim()}`, 'saving');
    onClose();
    // Direct receive: save the bill, then add all goods to stock right away
    createPurchase({ supplier, lines, expectedDate: expected || undefined, notes })
      .then(async (po) => {
        if (!permissions.canReceivePurchase) {
          showActionToast(`${po.poNumber} saved`, 'Your role cannot add stock — ask someone with Receive rights.', 'success');
          return;
        }
        try {
          await receivePurchase(po.id, {
            lines: po.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
            billNumber: billNo.trim() || undefined,
            billDate: billDate || undefined,
          });
          showActionToast(`${po.poNumber} saved`, `Stock added · ${po.lines.length} item(s) from ${po.supplier.name}`, 'success');
        } catch (e: any) {
          showActionToast(`${po.poNumber} saved, stock not added`, e?.message || 'Open the bill and tap Receive.', 'error');
        }
      })
      .catch((e: any) => {
        showActionToast('Could not save purchase', e?.message || 'The purchase could not be saved.', 'error');
      });
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="sky"
      icon={ShoppingBag}
      title={lowStock ? 'New Purchase from Low Stock' : 'New Purchase'}
      subtitle="Stock is added as soon as you save"
      wide
      footer={
        <PrimaryButton tone="indigo" busy={busy} onClick={submit}>
          Save Purchase
        </PrimaryButton>
      }
    >
      <PartyFields label="Supplier" value={supplier} onChange={setSupplier} suggestions={suppliers} listId="po-suppliers" />
      <div className="flex justify-between items-center pt-1">
        <div className="text-xs font-bold text-slate-700">Items</div>
        <SmallButton tone="indigo" icon={Plus} onClick={() => setRows((rs) => [...rs, { key: rowKey(), itemId: '', quantity: '', rate: '' }])}>
          Add Item
        </SmallButton>
      </div>
      {computed.map(({ r, item, amount }) => {
        const usedElsewhere = new Set(rows.filter((x) => x.key !== r.key).map((x) => x.itemId));
        return (
          <div key={r.key} className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex gap-2 items-start">
              <select
                className={inputCls}
                value={r.itemId}
                onChange={(e) => {
                  const it = items.find((i) => i.id === e.target.value);
                  update(r.key, { itemId: e.target.value, rate: it ? String(it.unitCost || '') : '' });
                }}
              >
                <option value="">— Choose item —</option>
                {sorted
                  .filter((it) => !usedElsewhere.has(it.id))
                  .map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} (stock {getItemQuantity(it)} {it.unit})
                    </option>
                  ))}
              </select>
              {rows.length > 1 && (
                <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="p-2 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label="Remove row">
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
            {item && (
              <div className="text-[11px] font-mono text-slate-500">
                In stock: <b>{getItemQuantity(item)} {item.unit}</b> · Min {item.minStock} {item.unit}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Field label="Qty">
                <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} />
              </Field>
              <Field label="Rate ₹">
                <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={r.rate} onChange={(e) => update(r.key, { rate: e.target.value })} />
              </Field>
            </div>
            <div className="text-right text-[11px] font-bold text-slate-900">{formatINR(amount)}</div>
          </div>
        );
      })}
      <Totals
        rows={[
          { label: 'Subtotal', value: formatINR(totals.subtotal) },
          { label: 'Bill total', value: formatINR(totals.grandTotal), bold: true },
        ]}
      />
      <div className="grid grid-cols-2 gap-2">
        <Field label="Supplier bill no.">
          <input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Bill date">
          <input className={inputCls} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Notes">
        <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
      </Field>
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Receive goods
// ---------------------------------------------------------------------------
const ReceiveSheet: React.FC<{ po: Purchase; showPrices: boolean; onClose: () => void; onSaved: () => void }> = ({ po, showPrices, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { receivePurchase } = useTrade();
  const [qty, setQty] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const l of po.lines) {
      const left = round2(l.quantity - ((po.receivedQty || {})[l.itemId] || 0));
      if (left > 0) init[l.itemId] = String(left);
    }
    return init;
  });
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(todayISODate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = po.lines.map((l) => {
    const got = (po.receivedQty || {})[l.itemId] || 0;
    const left = round2(l.quantity - got);
    const n = Number(qty[l.itemId]) || 0;
    const item = items.find((i) => i.id === l.itemId);
    const stock = item ? getItemQuantity(item) : 0;
    return { l, got, left, n, item, stock, over: n > left + 1e-9 };
  });
  const anyOver = lines.some((x) => x.over);
  const allAfter = lines.every((x) => x.got + x.n >= x.l.quantity - 1e-9);

  const submit = async () => {
    setError(null);
    if (anyOver) return setError('You can’t receive more than what is still pending on the order.');
    const input = lines.filter((x) => x.n > 0).map((x) => ({ itemId: x.l.itemId, quantity: x.n }));
    if (!input.length) return setError('Enter a received quantity for at least one item.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    setBusy(false);
    showActionToast('Saving…', `Receiving ${po.poNumber}`, 'saving');
    onClose();
    receivePurchase(po.id, { lines: input, billNumber, billDate })
      .then(() => {
        showActionToast('Goods received', 'Stock updated.', 'success');
      })
      .catch((e: any) => {
        showActionToast('Could not receive goods', e?.message || 'Could not receive the goods.', 'error');
      });
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="sky"
      icon={Truck}
      title={`Receive Goods · ${po.poNumber}`}
      subtitle={po.supplier.name}
      footer={
        <PrimaryButton tone="sky" busy={busy} disabled={anyOver} onClick={submit}>
          Receive into Stock
        </PrimaryButton>
      }
    >
      {lines.map(({ l, got, left, n, item, stock, over }) => (
        <div key={l.itemId} className={`rounded-xl border p-3 ${over ? 'border-rose-300 bg-rose-50/50' : 'border-slate-200'}`}>
          <div className="text-sm font-bold text-slate-800 mb-2">{l.itemName}</div>
          <div className="grid grid-cols-3 gap-2 text-[11px] items-end">
            <div>
              <div className="text-slate-400 font-semibold">Ordered</div>
              <div className="font-bold mt-1">
                {l.quantity} {l.unit}
              </div>
            </div>
            <div>
              <div className="text-slate-400 font-semibold">Received before</div>
              <div className="font-bold mt-1">
                {got} {l.unit}
              </div>
            </div>
            <Field label="Receive now">
              <input
                className={`${qtyInputCls} ${over ? 'border-rose-400' : 'border-sky-300 bg-sky-50'} font-bold`}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                disabled={left <= 0}
                placeholder={left <= 0 ? '—' : '0'}
                value={qty[l.itemId] || ''}
                onChange={(e) => setQty((q) => ({ ...q, [l.itemId]: e.target.value }))}
              />
            </Field>
          </div>
          <div className="text-[11px] mt-2">
            {left <= 0 ? (
              <span className="text-emerald-600 font-bold">Fully received</span>
            ) : over ? (
              <span className="text-rose-600 font-semibold">Only {left} {l.unit} is still pending</span>
            ) : n > 0 ? (
              <span className="text-slate-500">
                Stock {stock} → <b>{round2(stock + n)}</b> {l.unit}
                {showPrices && item && (
                  <>
                    {' '}
                    · Avg cost {formatINR(item.unitCost || 0)} → <b>{formatINR(weightedAverageCost(stock, item.unitCost || 0, n, l.rate))}</b> (bought at {formatINR(l.rate)})
                  </>
                )}
              </span>
            ) : (
              <span className="text-slate-400">{left} {l.unit} pending</span>
            )}
          </div>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Supplier bill no.">
          <input className={inputCls} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Bill date">
          <input className={inputCls} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </Field>
      </div>
      {!anyOver && lines.some((x) => x.n > 0) && (
        <InfoBox>
          After this, the order becomes <b>{allAfter ? 'Received' : 'Partly received'}</b>.
        </InfoBox>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Purchase return
// ---------------------------------------------------------------------------
const P_REASONS = ['Damaged', 'Wrong item', 'Poor quality', 'Excess quantity', 'Other'];

const PurchaseReturnSheet: React.FC<{ po: Purchase; showPrices: boolean; onClose: () => void; onSaved: (r: PurchaseReturn) => void }> = ({ po, showPrices, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { createPurchaseReturn } = useTrade();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState(P_REASONS[0]);
  const [vehicle, setVehicle] = useState('');
  const [date, setDate] = useState(todayISODate());
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = po.lines
    .filter((l) => ((po.receivedQty || {})[l.itemId] || 0) > 0)
    .map((l) => {
      const got = (po.receivedQty || {})[l.itemId] || 0;
      const already = (po.returnedQty || {})[l.itemId] || 0;
      const item = items.find((i) => i.id === l.itemId);
      const stock = item ? getItemQuantity(item) : 0;
      const left = round2(Math.min(got - already, stock));
      const n = Number(qty[l.itemId]) || 0;
      return { l, got, already, stock, left, n, over: n > left + 1e-9, ...calcLine({ quantity: n, rate: l.rate, gstPct: l.gstPct }) };
    });
  const totals = sumLines(lines);
  const anyOver = lines.some((x) => x.over);
  const pos = moneyPosition(po);
  const newBalance = round2(pos.balance - totals.grandTotal);

  const submit = async () => {
    setError(null);
    if (anyOver) return setError('A return quantity is more than allowed.');
    const input = lines.filter((x) => x.n > 0).map((x) => ({ itemId: x.l.itemId, quantity: x.n }));
    if (!input.length) return setError('Enter a return quantity for at least one item.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    setBusy(false);
    showActionToast('Saving…', `Return for ${po.poNumber}`, 'saving');
    onClose();
    createPurchaseReturn(po.id, { lines: input, reason, vehicleNumber: vehicle, date, notes })
      .then((r) => {
        showActionToast(`Return ${r.returnNumber} saved`, showPrices ? `Debit note ${formatINR(r.total)}` : 'Stock updated.', 'success');
      })
      .catch((e: any) => {
        showActionToast('Could not save return', e?.message || 'The return could not be saved.', 'error');
      });
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="amber"
      icon={Undo2}
      title={`Return to Supplier · ${po.poNumber}`}
      subtitle={po.supplier.name}
      footer={
        <PrimaryButton tone="amber" busy={busy} disabled={anyOver} onClick={submit}>
          {showPrices ? 'Save Return & Debit Note' : 'Save Return'}
        </PrimaryButton>
      }
    >
      {lines.map(({ l, got, already, stock, left, n, over }) => (
        <div key={l.itemId} className={`rounded-xl border p-3 ${over ? 'border-rose-300 bg-rose-50/50' : 'border-slate-200'}`}>
          <div className="text-sm font-bold text-slate-800 mb-2">{l.itemName}</div>
          <div className="grid grid-cols-3 gap-2 text-[11px] items-end">
            <div>
              <div className="text-slate-400 font-semibold">Received</div>
              <div className="font-bold mt-1">
                {got} {l.unit}
                {already ? <span className="text-amber-600"> (−{already})</span> : null}
              </div>
            </div>
            <div>
              <div className="text-slate-400 font-semibold">In stock now</div>
              <div className="font-bold mt-1">
                {stock} {l.unit}
              </div>
            </div>
            <Field label="Return now">
              <input
                className={`${qtyInputCls} ${over ? 'border-rose-400' : 'border-amber-300 bg-amber-50'} font-bold`}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                disabled={left <= 0}
                placeholder={left <= 0 ? '—' : '0'}
                value={qty[l.itemId] || ''}
                onChange={(e) => setQty((q) => ({ ...q, [l.itemId]: e.target.value }))}
              />
            </Field>
          </div>
          {over && <div className="text-[11px] text-rose-600 font-semibold mt-1.5">Only {Math.max(0, left)} {l.unit} can be returned</div>}
          {!over && n > 0 && (
            <div className="text-[11px] text-slate-500 mt-1.5">
              Stock goes {stock} → <b>{round2(stock - n)}</b> {l.unit}
            </div>
          )}
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Reason">
          <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
            {P_REASONS.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </Field>
        <Field label="Vehicle / LR">
          <input className={inputCls} value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="Optional" />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Date">
          <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Notes">
          <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      {showPrices && (
        <>
          <Totals
            rows={[
              { label: 'Subtotal', value: formatINR(totals.subtotal) },
              { label: 'Debit note', value: formatINR(totals.grandTotal), bold: true },
            ]}
          />
          {totals.grandTotal > 0 && (
            <InfoBox>
              {newBalance >= 0 ? (
                <>
                  Payable goes <b>{formatINR(Math.max(0, pos.balance))}</b> → <b>{formatINR(newBalance)}</b>.
                </>
              ) : (
                <>
                  This order is already paid, so <b>{formatINR(-newBalance)} refund is due from the supplier</b>.
                </>
              )}
            </InfoBox>
          )}
        </>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Edit Purchase Return
// ---------------------------------------------------------------------------
const EditPurchaseReturnSheet: React.FC<{
  r: PurchaseReturn;
  po: Purchase;
  showPrices: boolean;
  onClose: () => void;
  onSaved: (r: PurchaseReturn) => void;
}> = ({ r, po, showPrices, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { editPurchaseReturn } = useTrade();
  const [qty, setQty] = useState<Record<string, string>>(() =>
    r.lines.reduce((acc, l) => ({ ...acc, [l.itemId]: String(l.quantity) }), {})
  );
  const [reason, setReason] = useState(r.reason || P_REASONS[0]);
  const [vehicle, setVehicle] = useState(r.vehicleNumber || '');
  const [date, setDate] = useState(r.date || todayISODate());
  const [notes, setNotes] = useState(r.notes || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = po.lines
    .filter((l) => ((po.receivedQty || {})[l.itemId] || 0) > 0)
    .map((l) => {
      const got = (po.receivedQty || {})[l.itemId] || 0;
      const prevInThisReturn = r.lines.find((x) => x.itemId === l.itemId)?.quantity || 0;
      const otherReturns = Math.max(0, round2((po.returnedQty || {})[l.itemId] || 0) - prevInThisReturn);
      const item = items.find((i) => i.id === l.itemId);
      const stock = item ? getItemQuantity(item) : 0;
      const maxAllowed = round2(got - otherReturns);
      const stockCapacity = round2(stock + prevInThisReturn);
      const limit = Math.min(maxAllowed, stockCapacity);
      const n = Number(qty[l.itemId]) || 0;
      return {
        l,
        got,
        otherReturns,
        prevInThisReturn,
        stock,
        limit,
        n,
        over: n > limit + 1e-9,
        ...calcLine({ quantity: n, rate: l.rate, gstPct: l.gstPct }),
      };
    });

  const totals = sumLines(lines);
  const anyOver = lines.some((x) => x.over);
  const pos = moneyPosition(po);
  const newBalance = round2(pos.balance + (r.total || 0) - totals.grandTotal);

  const submit = async () => {
    setError(null);
    if (anyOver) return setError('A return quantity is more than allowed.');
    const input = lines.filter((x) => x.n > 0).map((x) => ({ itemId: x.l.itemId, quantity: x.n }));
    if (!input.length) return setError('Enter a return quantity for at least one item.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    setBusy(false);
    showActionToast('Saving…', `Updating ${r.returnNumber}`, 'saving');
    onClose();
    editPurchaseReturn(r.id, { lines: input, reason, vehicleNumber: vehicle, date, notes })
      .then((updated) => {
        showActionToast(`Return ${updated.returnNumber} updated`, showPrices ? `Debit note ${formatINR(updated.total)}.` : 'Stock updated.', 'success');
      })
      .catch((e: any) => {
        showActionToast('Could not update return', e?.message || 'The return could not be updated.', 'error');
      });
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="amber"
      icon={Undo2}
      title={`Edit Return · ${r.returnNumber}`}
      subtitle={`${po.poNumber} · ${po.supplier.name}`}
      footer={
        <PrimaryButton tone="amber" busy={busy} disabled={anyOver} onClick={submit}>
          {showPrices ? 'Update Return & Debit Note' : 'Update Return'}
        </PrimaryButton>
      }
    >
      {lines.map(({ l, got, otherReturns, prevInThisReturn, stock, limit, n, over }) => (
        <div key={l.itemId} className={`rounded-xl border p-3 ${over ? 'border-rose-300 bg-rose-50/50' : 'border-slate-200'}`}>
          <div className="text-sm font-bold text-slate-800 mb-2">{l.itemName}</div>
          <div className="grid grid-cols-3 gap-2 text-[11px] items-end">
            <div>
              <div className="text-slate-400 font-semibold">Received</div>
              <div className="font-bold mt-1">
                {got} {l.unit}
                {otherReturns ? <span className="text-amber-600"> (other −{otherReturns})</span> : null}
              </div>
            </div>
            <div>
              <div className="text-slate-400 font-semibold">Current stock</div>
              <div className="font-bold mt-1">
                {stock} {l.unit}
              </div>
            </div>
            <Field label="Return qty">
              <input
                className={`${qtyInputCls} ${over ? 'border-rose-400' : 'border-amber-300 bg-amber-50'} font-bold`}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                disabled={limit <= 0}
                placeholder={limit <= 0 ? '—' : '0'}
                value={qty[l.itemId] ?? ''}
                onChange={(e) => setQty((q) => ({ ...q, [l.itemId]: e.target.value }))}
              />
            </Field>
          </div>
          {over && <div className="text-[11px] text-rose-600 font-semibold mt-1.5">Max returnable is {Math.max(0, limit)} {l.unit}</div>}
          {!over && (
            <div className="text-[11px] text-slate-500 mt-1.5">
              Was: {prevInThisReturn} {l.unit} → Now: <b>{n} {l.unit}</b> (stock change: {round2(prevInThisReturn - n)} {l.unit})
            </div>
          )}
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Reason">
          <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
            {P_REASONS.map((res) => (
              <option key={res}>{res}</option>
            ))}
          </select>
        </Field>
        <Field label="Vehicle / LR">
          <input className={inputCls} value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="Optional" />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Date">
          <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Notes">
          <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      {showPrices && (
        <>
          <Totals
            rows={[
              { label: 'Subtotal', value: formatINR(totals.subtotal) },
              { label: 'Debit note', value: formatINR(totals.grandTotal), bold: true },
            ]}
          />
          {totals.grandTotal > 0 && (
            <InfoBox>
              {newBalance >= 0 ? (
                <>
                  Adjusted payable: <b>{formatINR(newBalance)}</b>.
                </>
              ) : (
                <>
                  Adjusted balance: <b>{formatINR(-newBalance)} refund due from supplier</b>.
                </>
              )}
            </InfoBox>
          )}
        </>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Order details: full page, same layout as the Sales bill screen
// ---------------------------------------------------------------------------
type PoMenuItem = { label: string; tone: 'indigo' | 'amber' | 'rose'; onClick: () => void };

const PurchaseDetailPage: React.FC<{
  po: Purchase;
  returns: PurchaseReturn[];
  showPrices: boolean;
  supplierDue: number | null;
  pdf: React.ReactNode;
  menuItems: PoMenuItem[];
  onReceive?: () => void;
  onPay?: () => void;
  onRefund?: () => void;
  onClose: () => void;
}> = ({ po, returns, showPrices, supplierDue, pdf, menuItems, onReceive, onPay, onRefund, onClose }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const { permissions: authPerms } = useAuth();
  const { showActionToast: toastMsg } = useInventory();
  const { editPurchasePayment, deletePurchasePayment } = useTrade();
  const [editPay, setEditPay] = useState<PaymentEntry | null>(null);
  const [delPay, setDelPay] = useState<PaymentEntry | null>(null);
  const canChangePay = !!authPerms.canRecordPurchasePayments && po.status !== 'cancelled';
  // Keep the payment's Cash & Bank entry in step (only for users who can see Cash & Bank)
  const syncCashBank = async (groupId: string | undefined, change: { date?: string; amountDelta?: number }) => {
    if (!groupId || !authPerms.canManageCashBank) return;
    const msg = await syncCashEntryFromPayment('supplier_payment', groupId, change);
    if (msg) toastMsg('Payment changed, but Cash & Bank was not updated', msg, 'error');
  };
  const pos = moneyPosition(po);
  const cancelled = po.status === 'cancelled';
  const billNo = poBillNo(po);
  const late = isPoLate(po, todayISODate());
  const payments = [
    ...(po.payments || []).map((p) => ({ ...p, refund: false })),
    ...(po.refunds || []).map((p) => ({ ...p, refund: true })),
  ];
  const toneCls: Record<PoMenuItem['tone'], string> = {
    indigo: 'text-indigo-700',
    amber: 'text-amber-700',
    rose: 'text-rose-600',
  };
  const STRIP: Record<string, { box: string; dot: string; text: string }> = {
    rose: { box: 'bg-rose-50 border-rose-200', dot: 'bg-rose-600', text: 'text-rose-800' },
    amber: { box: 'bg-amber-50 border-amber-200', dot: 'bg-amber-500', text: 'text-amber-800' },
    emerald: { box: 'bg-emerald-50 border-emerald-200', dot: 'bg-emerald-600', text: 'text-emerald-800' },
    slate: { box: 'bg-slate-100 border-slate-200', dot: 'bg-slate-400', text: 'text-slate-700' },
  };
  const strip = STRIP[cancelled ? 'slate' : pos.status === 'paid' ? 'emerald' : pos.status === 'unpaid' ? 'rose' : 'amber'];
  const stripRight = cancelled
    ? ''
    : pos.balance > 0.009
    ? `${formatINR(pos.balance)} due`
    : pos.balance < -0.009
    ? `${formatINR(-pos.balance)} refund due`
    : `${formatINR(pos.netPaid)} paid`;
  const plainMoney = (n: number) => formatINR(n).replace('₹', '');
  const billDateLabel = new Date(`${toLocalDayKey(billDateOf(po))}T12:00:00`).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  // Goods: how much of the order has arrived
  const totalOrd = po.lines.reduce((a, l) => a + (l.quantity || 0), 0);
  const totalGot = po.lines.reduce((a, l) => a + Math.min(l.quantity || 0, (po.receivedQty || {})[l.itemId] || 0), 0);
  const unit = po.lines.length === 1 && po.lines[0].unit ? po.lines[0].unit : 'pcs';
  const goodsText = cancelled
    ? 'Cancelled'
    : po.status === 'received'
    ? `Received ${totalGot} of ${totalOrd} ${unit}`
    : po.status === 'partly_received'
    ? `Part received · ${totalGot} of ${totalOrd} ${unit}`
    : `To receive · ${totalOrd} ${unit}`;
  const goodsCls = cancelled ? 'text-slate-500' : po.status === 'received' ? 'text-emerald-700' : late ? 'text-rose-700' : 'text-sky-700';
  const ITEM_GRID = showPrices
    ? 'grid grid-cols-[minmax(0,1fr)_40px_72px_84px] gap-x-1.5'
    : 'grid grid-cols-[minmax(0,1fr)_60px] gap-x-1.5';

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col">
      {/* Top bar: back, bill no., PDF, Share, menu */}
      <div className="bg-white px-2 py-2 flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-lg text-slate-700 shrink-0"
          aria-label="Back"
        >
          ←
        </button>
        <div className="flex-1 min-w-0 pl-1 text-[17px] font-extrabold text-slate-900 truncate">
          {billNo ? `Bill ${billNo}` : 'Bill'}
        </div>
        {pdf}
        {menuItems.length > 0 && (
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-700"
              aria-label="More actions"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 top-11 z-20 w-52 bg-white rounded-xl shadow-xl border border-slate-200 overflow-hidden">
                  {menuItems.map((it) => (
                    <button
                      key={it.label}
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        it.onClick();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-sm font-semibold border-b border-slate-100 hover:bg-slate-50 ${toneCls[it.tone]}`}
                    >
                      {it.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Status strip */}
      <div className={`border-y px-4 py-2.5 flex items-center justify-between gap-3 shrink-0 ${strip.box}`}>
        <span className={`flex items-center gap-2 text-sm font-extrabold min-w-0 ${strip.text}`}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${strip.dot}`} />
          {cancelled ? 'Cancelled' : showPrices ? PAY[pos.status].label : STATUS[po.status].label}
          {po.returnStatus && po.returnStatus !== 'none' && (
            <span className="font-semibold">· {po.returnStatus === 'fully_returned' ? 'Returned' : 'Partly returned'}</span>
          )}
        </span>
        {showPrices && stripRight && (
          <span className={`font-mono text-[15px] font-extrabold whitespace-nowrap ${strip.text}`}>{stripRight}</span>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-xl mx-auto p-3 space-y-2.5 pb-6">
          {/* Bill details */}
          <div className="bg-white rounded-2xl border border-slate-200 px-4 divide-y divide-slate-100 text-sm">
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500">Bill no.</span>
              <span className="font-extrabold text-slate-900">{billNo || '—'}</span>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500">Bill date</span>
              <span className="font-bold text-slate-900">{billDateLabel}</span>
            </div>
            <div className="flex justify-between items-start gap-3 py-2.5">
              <span className="text-slate-500 shrink-0">Supplier</span>
              <div className="text-right min-w-0">
                <div className="font-bold text-slate-900 break-words">{po.supplier.name}</div>
                {po.supplier.phone && <div className="text-xs text-slate-500">{po.supplier.phone}</div>}
                {showPrices && supplierDue !== null && supplierDue > 0.009 && (
                  <div className="text-xs font-semibold text-rose-700">you owe {formatINR(supplierDue)} in total</div>
                )}
              </div>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500 shrink-0">Stock</span>
              <span className={`font-semibold text-right min-w-0 break-words ${goodsCls}`}>{goodsText}</span>
            </div>
          </div>

          {/* Items and money */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className={`${ITEM_GRID} px-4 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500`}>
              <span>Item</span>
              <span className="text-right">Qty</span>
              {showPrices && <span className="text-right">Rate</span>}
              {showPrices && <span className="text-right">Amount</span>}
            </div>
            {po.lines.map((l) => {
              const got = (po.receivedQty || {})[l.itemId] || 0;
              const returned = (po.returnedQty || {})[l.itemId];
              const waiting = !cancelled && got < l.quantity - 1e-9;
              return (
                <div key={l.itemId} className={`${ITEM_GRID} px-4 py-2.5 border-b border-slate-100 items-baseline text-xs`}>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 text-[13px] break-words">{l.itemName}</div>
                    {(waiting || returned) ? (
                      <div className="text-[11px] text-slate-500">
                        {waiting ? <span className="text-sky-700">received {got} of {l.quantity}</span> : null}
                        {returned ? (
                          <span className="text-amber-700">{waiting ? ' · ' : ''}returned {returned}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <span className="text-right font-mono">{l.quantity}</span>
                  {showPrices && <span className="text-right font-mono">{plainMoney(l.rate)}</span>}
                  {showPrices && <span className="text-right font-mono font-bold text-slate-900">{plainMoney(l.amount)}</span>}
                </div>
              );
            })}
            {showPrices && (
              <div className="px-4 py-2.5 text-sm space-y-1.5">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Total</span>
                  <span className="font-mono font-bold text-slate-900">{formatINR(po.grandTotal)}</span>
                </div>
                {po.returnsTotal ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Returns</span>
                    <span className="font-mono font-bold text-amber-700">− {formatINR(po.returnsTotal)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Paid</span>
                  <span className="font-mono font-bold text-emerald-700">{formatINR(pos.netPaid)}</span>
                </div>
              </div>
            )}
          </div>

          {/* Deliveries */}
          {(po.receipts || []).length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-[13px]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">Deliveries</div>
              <div className="space-y-2">
                {po.receipts.map((r) => (
                  <div key={r.id} className="flex gap-2">
                    <span className="text-sky-600">●</span>
                    <span className="text-slate-700 min-w-0">
                      <b>{fmtDateTime(r.receivedAt)}</b> · {r.lines.map((l) => `${l.itemName} ${l.quantity}`).join(', ')} · by {r.receivedByName || '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* History */}
          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-[13px]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">History</div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <span className="text-indigo-600">●</span>
                <span className="text-slate-700">
                  Created by <b>{po.createdByName || '—'}</b> · {fmtDateTime(po.createdAt)}
                </span>
              </div>
              {showPrices &&
                payments.map((p) => (
                  <div key={p.id} className="flex gap-2">
                    <span className={p.refund ? 'text-amber-500' : 'text-emerald-600'}>●</span>
                    <span className="text-slate-700 flex-1">
                      {p.refund ? 'Refund received' : 'Paid'} · {fmtDate(p.date)} · {p.mode.toUpperCase()}
                      {p.note ? ` · ${p.note}` : ''}
                    </span>
                    <b className={`font-mono ${p.refund ? 'text-amber-600' : 'text-emerald-700'}`}>
                      {p.refund ? '−' : '+'}
                      {formatINR(p.amount)}
                    </b>
                    {!p.refund && canChangePay && (
                      <span className="flex items-center gap-0.5 -my-1">
                        <button
                          type="button"
                          onClick={() => setEditPay(p)}
                          aria-label="Edit payment"
                          className="w-8 h-8 rounded-lg text-slate-500 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDelPay(p)}
                          aria-label="Remove payment"
                          className="w-8 h-8 rounded-lg text-rose-500 hover:bg-rose-50 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                ))}
              {returns.map((r) => (
                <div key={r.id} className="flex gap-2">
                  <span className="text-amber-500">●</span>
                  <span className="text-slate-700 flex-1 min-w-0 truncate">
                    Return {r.returnNumber} · {r.lines.map((l) => `${l.itemName} × ${l.quantity}`).join(', ')}
                  </span>
                  {showPrices && <b className="font-mono text-amber-700">{formatINR(r.total)}</b>}
                </div>
              ))}
              {cancelled && (
                <div className="flex gap-2">
                  <span className="text-slate-400">●</span>
                  <span className="text-slate-600">Cancelled{po.cancelReason ? `: ${po.cancelReason}` : ''}</span>
                </div>
              )}
              {showPrices && payments.length === 0 && !cancelled && (
                <div className="flex gap-2 text-slate-500">
                  <span>○</span>
                  <span>No payments yet</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom: receive goods / make payment / refund received */}
      {(onReceive || onPay || onRefund) && (
        <div className="bg-white border-t border-slate-200 px-3 pt-2.5 pb-3 shrink-0">
          <div className="max-w-xl mx-auto flex gap-2">
            {onReceive && (
              <button
                type="button"
                onClick={onReceive}
                className="flex-1 h-12 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-base font-extrabold"
              >
                Receive goods
              </button>
            )}
            {onPay && (
              <button
                type="button"
                onClick={onPay}
                className="flex-1 h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-extrabold"
              >
                ₹ Make payment
              </button>
            )}
            {onRefund && (
              <button
                type="button"
                onClick={onRefund}
                className="flex-1 h-12 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-base font-extrabold"
              >
                Refund received
              </button>
            )}
          </div>
        </div>
      )}

      {editPay && (
        <EditSupplierPaymentSheet
          po={po}
          payment={editPay}
          onClose={() => setEditPay(null)}
          onSave={async (input) => {
            const old = editPay;
            await editPurchasePayment(po.id, old.id, { ...input, groupId: old.groupId });
            await syncCashBank(old.groupId, { date: input.date, amountDelta: round2(input.amount - old.amount) });
            toastMsg('Payment updated', po.poNumber, 'success');
          }}
        />
      )}
      <ConfirmDialog
        open={!!delPay}
        title="Remove this payment?"
        message={
          delPay
            ? `${formatINR(delPay.amount)} paid on ${fmtDate(delPay.date)} will be removed from ${po.poNumber}, and its Cash & Bank entry too. The amount due goes back up.`
            : ''
        }
        confirmLabel="Remove"
        onCancel={() => setDelPay(null)}
        onConfirm={async () => {
          const old = delPay;
          if (!old) return;
          await deletePurchasePayment(po.id, old.id);
          await syncCashBank(old.groupId, { amountDelta: -round2(old.amount) });
          setDelPay(null);
          toastMsg('Payment removed', po.poNumber, 'success');
        }}
      />
    </div>
  );
};

const SUPPLIER_PAY_MODES: { id: PaymentMode; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'upi', label: 'UPI' },
  { id: 'bank', label: 'Bank' },
  { id: 'cheque', label: 'Cheque' },
  { id: 'other', label: 'Other' },
];

/** Change the date, amount, mode or note of one supplier payment. */
const EditSupplierPaymentSheet: React.FC<{
  po: Purchase;
  payment: PaymentEntry;
  onClose: () => void;
  onSave: (p: { amount: number; date: string; mode: PaymentMode; note: string }) => Promise<void>;
}> = ({ po, payment, onClose, onSave }) => {
  const [amount, setAmount] = useState(String(payment.amount));
  const [date, setDate] = useState(payment.date || todayISODate());
  const [mode, setMode] = useState<PaymentMode>(SUPPLIER_PAY_MODES.some((m) => m.id === payment.mode) ? payment.mode : 'other');
  const [note, setNote] = useState(payment.note || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const maxAllowed = Math.max(0, round2(moneyPosition(po).balance + payment.amount));
  const submit = async () => {
    setError(null);
    const n = round2(Number(amount));
    if (!(n > 0)) return setError('Enter an amount more than 0.');
    if (n > maxAllowed + 0.009) return setError(`Amount can't be more than ${formatINR(maxAllowed)}.`);
    if (typeof navigator !== 'undefined' && !navigator.onLine) return setError('No internet connection — nothing was saved. Please try again.');
    setBusy(true);
    try {
      await onSave({ amount: n, date: date || todayISODate(), mode, note });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not update the payment.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      tone="emerald"
      icon={Wallet}
      title="Edit payment"
      subtitle={`${po.poNumber} · ${po.supplier.name}`}
      footer={
        <PrimaryButton tone="emerald" busy={busy} onClick={submit}>
          Save changes
        </PrimaryButton>
      }
    >
      <InfoBox>
        Most you can enter: <b>{formatINR(maxAllowed)}</b>
      </InfoBox>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount (₹) *">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
            className={inputCls}
            autoFocus
          />
        </Field>
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </Field>
      </div>
      <Field label="Mode">
        <select value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)} className={inputCls}>
          {SUPPLIER_PAY_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Note">
        <input type="text" value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
      </Field>
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Edit Purchase Order
// ---------------------------------------------------------------------------
const EditPurchaseSheet: React.FC<{ po: Purchase; onClose: () => void; onSaved: (p: Purchase) => void }> = ({ po, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { suppliers, editPurchase, editPurchaseBill } = useTrade();
  // A saved purchase whose goods are already in stock: stock moves by the difference when you save
  const isBill = po.status === 'received';
  const firstReceipt = (po.receipts || [])[0];

  const [supplier, setSupplier] = useState<PartyInfo>(() => ({
    name: po.supplier.name,
    phone: po.supplier.phone || '',
    gstin: po.supplier.gstin || '',
    address: po.supplier.address || '',
  }));

  const [rows, setRows] = useState<Row[]>(() =>
    po.lines.map((l) => ({
      key: Math.random().toString(36).slice(2),
      itemId: l.itemId,
      quantity: String(l.quantity),
      rate: String(l.rate || ''),
    }))
  );

  const [expected, setExpected] = useState(po.expectedDate || '');
  const [billNo, setBillNo] = useState(firstReceipt?.billNumber || '');
  const [billDate, setBillDate] = useState(firstReceipt?.billDate || '');
  const [notes, setNotes] = useState(po.notes || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sorted = useMemo(
    () => [...items].sort((a, b) => (a.type === 'raw_material' ? 0 : 1) - (b.type === 'raw_material' ? 0 : 1) || a.name.localeCompare(b.name)),
    [items]
  );

  const computed = rows.map((r) => ({
    r,
    item: items.find((i) => i.id === r.itemId),
    ...calcLine({ quantity: Number(r.quantity) || 0, rate: Number(r.rate) || 0 }),
  }));
  const totals = sumLines(computed.filter((c) => c.item));
  const update = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const returnedOf = (itemId: string) => Number((po.returnedQty || {})[itemId]) || 0;
  const stockChanges = isBill
    ? Array.from(new Set([...po.lines.map((l) => l.itemId), ...rows.filter((r) => r.itemId).map((r) => r.itemId)]))
        .map((id) => {
          const row = rows.find((r) => r.itemId === id);
          const it = items.find((i) => i.id === id);
          const delta = round2((row ? Number(row.quantity) || 0 : 0) - (Number((po.receivedQty || {})[id]) || 0));
          return { id, it, name: it?.name || po.lines.find((l) => l.itemId === id)?.itemName || 'Item', delta };
        })
        .filter((c) => Math.abs(c.delta) > 1e-9)
    : [];
  const paid = moneyPosition(po).netPaid;
  const balanceAfter = round2(totals.grandTotal - (po.returnsTotal || 0) - paid);

  const submit = async () => {
    setError(null);
    if (!supplier.name.trim()) return setError('Enter the supplier name.');
    const filled = rows.filter((r) => r.itemId);
    if (!filled.length) return setError('Add at least one item.');
    if (filled.some((r) => !(Number(r.quantity) > 0))) return setError('Enter a quantity on every item row.');
    if (isBill) {
      for (const l of po.lines) {
        const ret = returnedOf(l.itemId);
        if (ret <= 0) continue;
        const row = filled.find((r) => r.itemId === l.itemId);
        if (!row) return setError(`${l.itemName} has a return, so it can't be removed from this purchase.`);
        if (Number(row.quantity) < ret - 1e-9) {
          return setError(`${l.itemName}: ${ret} ${l.unit} was returned, so the quantity can't be less than ${ret}.`);
        }
      }
      for (const c of stockChanges) {
        if (c.delta < 0 && c.it && getItemQuantity(c.it) < -c.delta - 1e-9) {
          return setError(
            `Only ${getItemQuantity(c.it)} ${c.it.unit} of ${c.name} is in stock, so ${-c.delta} can't be taken out. Some may already be used or sold.`
          );
        }
      }
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    const lines: PurchaseLineInput[] = filled.map((r) => ({
      itemId: r.itemId,
      quantity: Number(r.quantity),
      rate: Number(r.rate) || 0,
      gstPct: po.lines.find((l) => l.itemId === r.itemId)?.gstPct || 0,
    }));
    setBusy(false);
    showActionToast('Saving…', `Updating ${po.poNumber}`, 'saving');
    onClose();
    const job = isBill
      ? editPurchaseBill(po.id, { supplier, lines, billNumber: billNo, billDate, notes })
      : editPurchase(po.id, { supplier, lines, expectedDate: expected, notes });
    job
      .then((updated) => {
        showActionToast(`${updated.poNumber} updated`, isBill && stockChanges.length ? 'Changes saved. Stock updated.' : 'Changes saved.', 'success');
      })
      .catch((e: any) => {
        showActionToast(`Could not update ${po.poNumber}`, e?.message || 'The changes could not be saved.', 'error');
      });
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={Pencil}
      title={isBill ? `Edit purchase · ${po.poNumber}` : `Edit PO · ${po.poNumber}`}
      subtitle={isBill ? 'Stock changes by the difference when you save' : 'Modify order details before receiving items'}
      wide
      footer={
        <PrimaryButton tone="indigo" busy={busy} onClick={submit}>
          {isBill ? 'Save changes' : 'Save Purchase Order'}
        </PrimaryButton>
      }
    >
      <PartyFields label="Supplier" value={supplier} onChange={setSupplier} suggestions={suppliers} listId="edit-po-suppliers" />
      <div className="flex justify-between items-center pt-1">
        <div className="text-xs font-bold text-slate-700">Items</div>
        <SmallButton tone="indigo" icon={Plus} onClick={() => setRows((rs) => [...rs, { key: Math.random().toString(36).slice(2), itemId: '', quantity: '', rate: '' }])}>
          Add Item
        </SmallButton>
      </div>
      {computed.map(({ r, item, amount }) => {
        const usedElsewhere = new Set(rows.filter((x) => x.key !== r.key).map((x) => x.itemId));
        const returned = isBill ? returnedOf(r.itemId) : 0;
        return (
          <div key={r.key} className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex gap-2 items-start">
              <select
                className={inputCls}
                value={r.itemId}
                onChange={(e) => {
                  const it = items.find((i) => i.id === e.target.value);
                  update(r.key, { itemId: e.target.value, rate: it ? String(it.unitCost || '') : '' });
                }}
              >
                <option value="">— Choose item —</option>
                {sorted
                  .filter((it) => !usedElsewhere.has(it.id))
                  .map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} ({it.type.replace('_', ' ')})
                    </option>
                  ))}
              </select>
              {rows.length > 1 && returned <= 0 && (
                <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="p-2 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label="Remove row">
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label={`Qty${item ? ` (${item.unit})` : ''}`}>
                <input className={qtyInputCls} type="number" inputMode="decimal" min="0" step="any" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} />
              </Field>
              <Field label="Rate (₹)">
                <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={r.rate} onChange={(e) => update(r.key, { rate: e.target.value })} />
              </Field>
            </div>
            <div className="flex justify-between items-center gap-2 text-xs text-slate-600">
              <span className="text-[11px] font-semibold text-amber-700">{returned > 0 ? `Returned ${returned}` : ''}</span>
              <span className="font-mono">
                Line total: <b className="text-slate-900">{formatINR(amount)}</b>
              </span>
            </div>
          </div>
        );
      })}

      {isBill ? (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Supplier bill no.">
            <input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="Optional" />
          </Field>
          <Field label="Bill date">
            <input className={inputCls} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </Field>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Expected by">
            <input className={inputCls} type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
          </Field>
          <Field label="Notes">
            <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </Field>
        </div>
      )}
      {isBill && (
        <Field label="Notes">
          <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </Field>
      )}

      <Totals
        rows={[
          { label: 'Subtotal', value: formatINR(totals.subtotal) },
          { label: isBill ? 'Bill total' : 'Grand total', value: formatINR(totals.grandTotal), bold: true },
        ]}
      />
      {stockChanges.length > 0 && (
        <InfoBox>
          Stock when you save:{' '}
          {stockChanges.map((c, i) => (
            <span key={c.id}>
              {i > 0 ? ', ' : ''}
              <b>{c.name}</b> {c.delta > 0 ? '+' : '−'}
              {Math.abs(c.delta)}
              {c.it ? ` ${c.it.unit}` : ''}
            </span>
          ))}
        </InfoBox>
      )}
      {isBill && paid > 0.009 && (
        <InfoBox>
          {formatINR(paid)} is already paid on this purchase.{' '}
          {balanceAfter < -0.009
            ? `After this change the supplier owes you ${formatINR(-balanceAfter)} back.`
            : balanceAfter > 0.009
            ? `${formatINR(balanceAfter)} will be left to pay.`
            : 'It stays fully paid.'}
        </InfoBox>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};


// ---------------------------------------------------------------------------
// Supplier account page (khata) — like the customer page
// ---------------------------------------------------------------------------
const ddmmyySup = (iso?: string) => {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getFullYear()).slice(-2)}`;
};
const plainSup = (n: number) => Math.round(n).toLocaleString('en-IN');
const billDateOf = (p: Purchase) => (p.receipts || []).find((r) => r.billDate)?.billDate || p.createdAt;

type SupRow = {
  id: string;
  ts: string;
  date: string;
  detail: string;
  sub?: string;
  bill: number | null;
  paid: number | null;
  purchaseId?: string;
  bal: number;
  stmt: Omit<SupplierStatementRow, 'date' | 'credit' | 'debit' | 'owed'>;
};

const SupplierAccountPage: React.FC<{
  supplier: SupplierSummary;
  purchases: Purchase[];
  returns: PurchaseReturn[];
  showPrices: boolean;
  canPay: boolean;
  canCreate: boolean;
  onBack: () => void;
  onOpenBill: (id: string) => void;
  onPay: () => void;
  onNewPurchase: () => void;
  onEdit?: () => void;
}> = ({ supplier, purchases, returns, showPrices, canPay, canCreate, onBack, onOpenBill, onPay, onNewPurchase, onEdit }) => {
  const live = purchases.filter((p) => p.status !== 'cancelled');
  const rows = useMemo(() => {
    const ev: Omit<SupRow, 'bal'>[] = [];
    for (const p of live) {
      const bd = billDateOf(p);
      const billNo = (p.receipts || []).find((r) => r.billNumber)?.billNumber;
      ev.push({
        id: `bill-${p.id}`,
        ts: /^\d{4}-\d{2}-\d{2}$/.test(bd) ? `${bd}T00:00:00` : bd,
        date: bd,
        detail: billNo ? `Bill ${billNo}` : p.poNumber,
        sub: p.lines.map((l) => `${l.itemName} × ${l.quantity}`).join(', '),
        bill: p.grandTotal || 0,
        paid: null,
        purchaseId: p.id,
        stmt: {
          docNo: billNo || '',
          type: 'Purc',
          account: 'Purchase A/c.',
          notes: [],
          items: p.lines.map((l) => ({ name: l.itemName, quantity: l.quantity, rate: l.rate, amount: l.amount })),
        },
      });
      for (const pay of p.payments || []) {
        ev.push({
          id: `pay-${p.id}-${pay.id}`,
          ts: pay.date && pay.date.length === 10 ? `${pay.date}T12:00:00` : pay.date || p.createdAt,
          date: pay.date || p.createdAt,
          detail: `Payment · ${(pay.mode || 'cash').toUpperCase()}`,
          sub: (billNo ? `Bill ${billNo}` : p.poNumber) + (pay.note ? ` · ${pay.note}` : ''),
          bill: null,
          paid: pay.amount || 0,
          stmt: {
            docNo: '',
            type: 'Pymt',
            account: `${({ cash: 'Cash', upi: 'UPI', bank: 'Bank', cheque: 'Cheque' } as Record<string, string>)[pay.mode || 'cash'] || 'Cash'} Account`,
            notes: billNo ? [`Against Bill ${billNo}${pay.note ? ` · ${pay.note}` : ''}`] : pay.note ? [pay.note] : [],
            items: [],
          },
        });
      }
      for (const rf of p.refunds || []) {
        ev.push({
          id: `ref-${p.id}-${rf.id}`,
          ts: rf.date && rf.date.length === 10 ? `${rf.date}T12:00:00` : rf.date || p.createdAt,
          date: rf.date || p.createdAt,
          detail: `Refund received · ${(rf.mode || 'cash').toUpperCase()}`,
          sub: billNo ? `Bill ${billNo}` : p.poNumber,
          bill: rf.amount || 0,
          paid: null,
          stmt: { docNo: '', type: 'Rcpt', account: 'Refund received', notes: billNo ? [`Against Bill ${billNo}`] : [], items: [] },
        });
      }
    }
    for (const r of returns) {
      ev.push({
        id: `ret-${r.id}`,
        ts: r.date && r.date.length === 10 ? `${r.date}T18:00:00` : r.date || r.createdAt,
        date: r.date || r.createdAt,
        detail: `Return · ${r.returnNumber}`,
        sub: r.lines.map((l: any) => `${l.itemName} × ${l.quantity}`).join(', '),
        bill: null,
        paid: r.total || 0,
        stmt: {
          docNo: r.returnNumber,
          type: 'PRet',
          account: 'Purchase Return',
          notes: [],
          items: r.lines.map((l: any) => ({ name: l.itemName, quantity: l.quantity, rate: l.rate || 0, amount: l.amount || (l.rate || 0) * l.quantity })),
        },
      });
    }
    if (Math.abs(supplier.openingDue) > 0.009) {
      ev.push({
        id: 'opening',
        ts: '1970-01-01T00:00:00',
        date: '',
        detail: 'Opening balance',
        sub: supplier.openingDue < 0 ? 'Cr · you owe' : 'Db · supplier owes you',
        bill: supplier.openingDue < 0 ? -supplier.openingDue : null,
        paid: supplier.openingDue > 0 ? supplier.openingDue : null,
        stmt: { docNo: '', type: '', account: 'Opening Balance', notes: [], items: [] },
      });
    }
    ev.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());
    let bal = 0;
    return ev.map((e) => {
      bal += (e.bill || 0) - (e.paid || 0);
      return { ...e, bal: Math.round(bal * 100) / 100 };
    });
  }, [live, returns, supplier.openingDue]);

  const totalBought = live.reduce((a, p) => a + (p.grandTotal || 0), 0);
  const toPay = Math.round((live.reduce((a, p) => a + moneyPosition(p).balance, 0) - supplier.openingDue) * 100) / 100;
  const totalPaid = live.reduce((a, p) => a + moneyPosition(p).netPaid, 0);
  const hasPhone = (supplier.phone || '').replace(/\D/g, '').length >= 6;
  const [sharing, setSharing] = useState(false);
  const shareStatement = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const blob = supplierStatementPdf({
        supplierName: supplier.name,
        rows: rows.map((r) => ({
          ...r.stmt,
          date: r.date,
          credit: r.bill || 0,
          debit: r.paid || 0,
          owed: r.bal,
        })),
      });
      await shareOrDownloadPdf(blob, `Statement_${supplier.name.replace(/\s+/g, '_') || 'Supplier'}.pdf`, `${supplier.name} — Statement`, 'share');
    } catch {
      /* cancelled or failed share: nothing to do */
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="space-y-3">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-sky-700 cursor-pointer py-1">
        <ChevronRight className="w-4 h-4 rotate-180" />
        <span>Suppliers</span>
      </button>
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-full bg-sky-50 border border-sky-200 text-sky-700 font-bold text-sm flex items-center justify-center shrink-0">
            {(supplier.name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-black text-slate-900 leading-snug break-words" style={CLAMP_2_LINES}>{supplier.name}</div>
            {supplier.phone && <div className="text-xs text-slate-500">{supplier.phone}</div>}
          </div>
          {onEdit && (
            <button type="button" onClick={onEdit} aria-label="Edit supplier" className="w-9 h-9 rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50 flex items-center justify-center shrink-0 cursor-pointer">
              <Pencil className="w-4 h-4" />
            </button>
          )}
          {showPrices && (
            <div className="text-right shrink-0">
              <div className={`text-[10px] font-bold uppercase tracking-wider ${toPay > 0.009 ? 'text-amber-700' : 'text-emerald-700'}`}>
                {toPay > 0.009 ? 'To pay' : toPay < -0.009 ? 'Refund due' : 'Settled'}
              </div>
              {Math.abs(toPay) > 0.009 && (
                <div className={`text-base font-black font-mono tabular-nums ${toPay > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{formatINR(Math.abs(toPay), false)}</div>
              )}
            </div>
          )}
        </div>
        <div className="flex gap-2">
          {hasPhone && (
            <a href={`tel:${supplier.phone.replace(/\s+/g, '')}`} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50">
              📞 Call
            </a>
          )}
          {canPay && showPrices && toPay > 0.009 && (
            <button type="button" onClick={onPay} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer active:scale-95 whitespace-nowrap">
              ₹ Pay supplier
            </button>
          )}
          {canCreate && (
            <button type="button" onClick={onNewPurchase} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white cursor-pointer active:scale-95 whitespace-nowrap">
              <Plus className="w-3.5 h-3.5" /> Purchase
            </button>
          )}
        </div>
        {showPrices && (
          <div className="grid grid-cols-3 gap-2 pt-1 text-center">
            <div className="bg-slate-50 rounded-xl px-2 py-2 border border-slate-100">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Bought</div>
              <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-slate-900 truncate">{formatINR(totalBought, false)}</div>
            </div>
            <div className="bg-slate-50 rounded-xl px-2 py-2 border border-slate-100">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Paid</div>
              <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-emerald-700 truncate">{formatINR(totalPaid, false)}</div>
            </div>
            <div className="bg-slate-50 rounded-xl px-2 py-2 border border-slate-100">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Bills</div>
              <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-slate-900">{live.length}</div>
            </div>
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="grid grid-cols-[46px_minmax(0,1fr)_56px_56px_60px] gap-1 px-2 py-2.5 bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          <div>Date</div>
          <div>Detail</div>
          <div className="text-right">Bill</div>
          <div className="text-right">Paid</div>
          <div className="text-right">Bal</div>
        </div>
        {rows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">No purchases yet.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {rows.map((r) => (
              <div
                key={r.id}
                onClick={() => r.purchaseId && onOpenBill(r.purchaseId)}
                className={`grid grid-cols-[46px_minmax(0,1fr)_56px_56px_60px] gap-1 px-2 py-2.5 text-[11px] sm:text-xs ${r.purchaseId ? 'cursor-pointer hover:bg-sky-50/50' : ''}`}
              >
                <div className="text-slate-500 text-[9.5px] sm:text-xs whitespace-nowrap">{ddmmyySup(r.date) || '—'}</div>
                <div className="min-w-0">
                  <div className="font-semibold leading-snug text-slate-800">{r.detail}</div>
                  {r.sub && <div className="text-[10px] text-slate-400 leading-tight mt-0.5 truncate">{r.sub}</div>}
                </div>
                <div className="text-right font-mono tabular-nums text-[10px] sm:text-xs text-amber-700">{showPrices && r.bill ? plainSup(r.bill) : '—'}</div>
                <div className="text-right font-mono tabular-nums text-[10px] sm:text-xs text-emerald-700">{showPrices && r.paid ? plainSup(r.paid) : '—'}</div>
                <div className="text-right font-mono tabular-nums font-bold text-[10px] sm:text-xs text-slate-900">{showPrices ? plainSup(r.bal) : ''}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {rows.length > 0 && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={shareStatement}
            disabled={sharing}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-sky-700 bg-sky-50 hover:bg-sky-100 border border-sky-200 transition cursor-pointer active:scale-95 disabled:opacity-50"
          >
            <FileText className="w-4 h-4" />
            <span>{sharing ? 'Creating PDF…' : 'Share statement'}</span>
          </button>
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Edit supplier — phone, address, GSTIN and opening balance (Cr / Db)
// ---------------------------------------------------------------------------
const EditSupplierSheet: React.FC<{
  supplier: SupplierSummary;
  onClose: () => void;
  onSaved: () => void;
}> = ({ supplier, onClose, onSaved }) => {
  const { saveSupplier } = useTrade();
  // Cr = you owe the supplier (stored negative), Db = the supplier owes you (stored positive)
  const [obType, setObType] = useState<'cr' | 'db'>(supplier.openingDue > 0 ? 'db' : 'cr');
  const [oldDue, setOldDue] = useState(supplier.openingDue ? String(Math.abs(supplier.openingDue)) : '');
  const [phone, setPhone] = useState(supplier.phone || '');
  const [address, setAddress] = useState(supplier.address || '');
  const [gstin, setGstin] = useState(supplier.gstin || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const amt = Math.max(0, Number(oldDue) || 0);
      await saveSupplier({
        docId: supplier.savedId,
        details: { name: supplier.name, phone: phone.trim(), address: address.trim(), gstin: gstin.trim() },
        openingDue: obType === 'db' ? amt : -amt,
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save supplier.');
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="sky"
      icon={Pencil}
      title="Edit supplier"
      subtitle={supplier.name}
      footer={
        <PrimaryButton tone="sky" busy={busy} onClick={submit}>
          Save
        </PrimaryButton>
      }
    >
      <Field label="Phone">
        <input className={inputCls} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" />
      </Field>
      <Field label="Address">
        <input className={inputCls} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Address, city" />
      </Field>
      <Field label="GSTIN">
        <input className={inputCls} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="Optional" />
      </Field>
      <OpeningBalanceField type={obType} amount={oldDue} onType={setObType} onAmount={setOldDue} />
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// New Purchase — full page (like New Sale). Saves, adds stock, optional paid now
// ---------------------------------------------------------------------------
type NPRow = { key: string; itemId: string; qty: string; rate: string };

const NewPurchasePage: React.FC<{
  lowStock: boolean;
  initialSupplier?: PartyInfo;
  supplierList: SupplierSummary[];
  purchases: Purchase[];
  showPrices: boolean;
  onClose: () => void;
  onSaved: (po: Purchase, warning?: string) => void;
}> = ({ lowStock, initialSupplier, supplierList, purchases, showPrices, onClose, onSaved }) => {
  const { items, showActionToast } = useInventory();
  const { suppliers, createPurchase, receivePurchase, recordPurchasePayment } = useTrade();
  const { permissions, realUserUid, realUserName } = useAuth();
  const [payCashAccountId, setPayCashAccountId] = useState('');

  const lastRate = useMemo(() => {
    const map = new Map<string, number>();
    const sorted = [...purchases].filter((p) => p.status !== 'cancelled').sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    for (const p of sorted) for (const l of p.lines) if (!map.has(l.itemId) && l.rate > 0) map.set(l.itemId, l.rate);
    return map;
  }, [purchases]);
  const rateFor = (id: string) => {
    const it = items.find((i) => i.id === id);
    return lastRate.get(id) ?? (it?.unitCost || 0);
  };

  const [supplier, setSupplier] = useState<PartyInfo>(initialSupplier || { name: '', phone: '', gstin: '', address: '' });
  const [showSupList, setShowSupList] = useState(false);
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(todayISODate());
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<NPRow[]>(() => {
    if (!lowStock) return [];
    return items
      .filter((i) => getItemQuantity(i) <= (i.minStock || 0) && i.type !== 'finished_good')
      .map((i) => ({
        key: rowKey(),
        itemId: i.id,
        qty: String(Math.max(1, round2((i.minStock || 0) * 2 - getItemQuantity(i)))),
        rate: String(rateFor(i.id) || ''),
      }));
  });
  const [adding, setAdding] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [payType, setPayType] = useState<'none' | 'full' | 'part'>('none');
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState<string>('cash');
  const [error, setError] = useState<string | null>(null);

  const computed = rows.map((r) => {
    const item = items.find((i) => i.id === r.itemId);
    return { r, item, ...calcLine({ quantity: Number(r.qty) || 0, rate: Number(r.rate) || 0 }) };
  });
  const totals = sumLines(computed.filter((c) => c.item));
  const total = totals.grandTotal;
  const paidNow = payType === 'full' ? total : payType === 'part' ? Math.min(total, Number(payAmt) || 0) : 0;
  const update = (key: string, patch: Partial<NPRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const supQ = supplier.name.trim().toLowerCase();
  const supMatches = (suppliers || [])
    .filter((s) => !supQ || s.name.toLowerCase().includes(supQ))
    .slice(0, 8);
  const dueFor = (name: string) => supplierList.find((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase())?.balanceToPay || 0;
  const currentDue = supplier.name.trim() ? dueFor(supplier.name) : 0;

  const submit = () => {
    setError(null);
    if (!supplier.name.trim()) return setError('Enter the supplier name.');
    const filled = rows.filter((r) => r.itemId);
    if (!filled.length) return setError('Add at least one item.');
    if (filled.some((r) => !(Number(r.qty) > 0))) return setError('Enter a quantity on every item.');
    if (payType === 'part' && !(Number(payAmt) > 0)) return setError('Enter the amount paid now.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) return setError('No internet connection — nothing was saved. Please try again.');
    const lines: PurchaseLineInput[] = filled.map((r) => ({ itemId: r.itemId, quantity: Number(r.qty), rate: Number(r.rate) || 0, gstPct: 0 }));
    const pay = paidNow;
    const mode = payMode;
    const date = billDate || todayISODate();
    showActionToast('Saving…', `Purchase from ${supplier.name.trim()}`, 'saving');
    onClose();
    createPurchase({ supplier, lines, notes })
      .then(async (po) => {
        let stockMsg = 'Stock added';
        if (permissions.canReceivePurchase) {
          try {
            await receivePurchase(po.id, {
              lines: po.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
              billNumber: billNo.trim() || undefined,
              billDate: date,
            });
          } catch (e: any) {
            stockMsg = 'Stock NOT added — open the bill and tap Receive';
          }
        } else {
          stockMsg = 'Your role cannot add stock';
        }
        if (pay > 0.009 && permissions.canRecordPurchasePayments) {
          try {
            const linkId = newId();
            await recordPurchasePayment(po.id, { amount: round2(pay), date, mode: mode as any, note: 'Paid at purchase', groupId: linkId });
            if (payCashAccountId) {
              const msg = await mirrorPaymentsToCashBank({ uid: realUserUid, name: realUserName || 'User' }, [
                { accountId: payCashAccountId, date, kind: 'out', amount: round2(pay), title: supplier.name.trim() || 'Supplier', note: po.poNumber, linkType: 'supplier_payment', linkId },
              ]);
              if (msg) showActionToast('Saved, but not added to Cash & Bank', msg, 'error');
            }
          } catch (e: any) {
            showActionToast('Payment not saved', e?.message || 'Add it from the supplier page.', 'error');
          }
        }
        onSaved(po, stockMsg === 'Stock added' ? undefined : stockMsg);
      })
      .catch((e: any) => showActionToast('Could not save purchase', e?.message || 'The purchase could not be saved.', 'error'));
  };

  return (
    <div className="max-w-3xl mx-auto pb-40 space-y-3">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onClose} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-sky-700 cursor-pointer py-1">
          <ChevronRight className="w-4 h-4 rotate-180" />
          <span>Cancel</span>
        </button>
        <div className="flex-1 text-center font-black text-slate-900">{lowStock ? 'New Purchase (Low stock)' : 'New Purchase'}</div>
        <div className="w-16" />
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2 shadow-2xs">
        <Field label="Supplier *">
          <div className="relative">
            <input
              className={inputCls}
              value={supplier.name}
              placeholder="Search or type supplier name"
              onFocus={() => setShowSupList(true)}
              onBlur={() => setTimeout(() => setShowSupList(false), 150)}
              onChange={(e) => {
                setSupplier({ ...supplier, name: e.target.value });
                setShowSupList(true);
                setError(null);
              }}
            />
            {showSupList && supMatches.length > 0 && (
              <div className="absolute left-0 right-0 mt-1 bg-white rounded-xl shadow-xl border border-slate-200 z-30 max-h-56 overflow-y-auto divide-y divide-slate-100">
                {supMatches.map((s) => {
                  const due = dueFor(s.name);
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSupplier({ name: s.name, phone: s.phone || '', gstin: s.gstin || '', address: s.address || '' });
                        setShowSupList(false);
                      }}
                      className="w-full text-left px-3 py-2.5 flex items-center gap-2 hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold text-slate-800 truncate">{s.name}</div>
                        {s.phone && <div className="text-[10px] text-slate-400">{s.phone}</div>}
                      </div>
                      {showPrices && due > 0.009 && <span className="text-[11px] font-bold text-amber-700 shrink-0">To pay {formatINR(due, false)}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </Field>
        {showPrices && currentDue > 0.009 && (
          <div className="text-[11px] font-semibold text-amber-700">Already to pay: {formatINR(currentDue, false)}</div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Phone">
            <input className={inputCls} inputMode="tel" value={supplier.phone || ''} onChange={(e) => setSupplier({ ...supplier, phone: e.target.value })} placeholder="Optional" />
          </Field>
          <Field label="Supplier bill no.">
            <input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="Optional" />
          </Field>
        </div>
        <Field label="Bill date">
          <input className={inputCls} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
        </Field>
      </div>

      <div className="flex items-center justify-between px-1">
        <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Items ({rows.length})</div>
        <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 cursor-pointer py-1">
          <Search className="w-4 h-4" />
          <span>Add item</span>
        </button>
      </div>

      {rows.length === 0 ? (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="w-full bg-white rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 cursor-pointer hover:bg-slate-50"
        >
          Tap to add items
        </button>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 shadow-2xs">
          <div className="grid grid-cols-3 gap-2 px-3 py-2 bg-slate-50 rounded-t-2xl text-[10px] font-bold uppercase tracking-wider text-slate-500">
            <div>Qty</div>
            <div>Rate</div>
            <div className="text-right">Amount</div>
          </div>
          {computed.map(({ r, item, amount }) => (
            <div key={r.key} className="p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-900 truncate">{item?.name || 'Item'}</div>
                  {item && (
                    <div className="text-[11px] text-slate-400">
                      Stock {getItemQuantity(item)} {item.unit}
                      {getItemQuantity(item) <= (item.minStock || 0) ? ' · ⚠ low' : ''}
                    </div>
                  )}
                </div>
                <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer" aria-label="Remove item">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 mt-2 items-center">
                <div className="relative">
                  <input className={inputCls + ' pr-9'} type="number" inputMode="decimal" min="0" step="any" value={r.qty} placeholder="0" onChange={(e) => update(r.key, { qty: e.target.value })} />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400">{item?.unit}</span>
                </div>
                <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={r.rate} placeholder="₹" onChange={(e) => update(r.key, { rate: e.target.value })} />
                <div className="text-right font-mono font-bold text-sm tabular-nums text-slate-900">{formatINR(amount, false)}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Field label="Notes">
        <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
      </Field>
      <ErrorBox message={error} />

      <div className="fixed left-0 right-0 lg:left-64 bottom-0 z-30 bg-white border-t border-slate-200 shadow-[0_-6px_16px_rgba(0,0,0,0.06)]" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="max-w-3xl mx-auto px-4 pt-2 pb-3">
          <div className="flex justify-between text-xs text-slate-500">
            <span>{rows.length} item{rows.length === 1 ? '' : 's'}</span>
            {permissions.canRecordPurchasePayments && (
              <button type="button" onClick={() => setPayOpen(true)} className="font-semibold text-slate-600 cursor-pointer">
                Paid now: <b className="text-emerald-700">{formatINR(paidNow, false)}</b> ▸
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 mt-1">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Bill total</div>
              <div className="text-xl font-black font-mono tabular-nums text-slate-900">{formatINR(total, false)}</div>
            </div>
            <button type="button" onClick={submit} className="ml-auto px-6 py-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-black text-sm cursor-pointer active:scale-95">
              Save purchase
            </button>
          </div>
        </div>
      </div>

      {adding && (
        <PurchaseItemPicker
          exclude={rows.map((r) => r.itemId)}
          rateFor={rateFor}
          lastRate={lastRate}
          onClose={() => setAdding(false)}
          onPick={(id) => setRows((rs) => [...rs, { key: rowKey(), itemId: id, qty: '', rate: String(rateFor(id) || '') }])}
        />
      )}

      {payOpen && (
        <Sheet
          open
          onClose={() => setPayOpen(false)}
          tone="emerald"
          icon={Wallet}
          title="Paid now"
          subtitle={`Bill total ${formatINR(total, false)}`}
          footer={
            <PrimaryButton tone="emerald" onClick={() => setPayOpen(false)}>
              Done
            </PrimaryButton>
          }
        >
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                ['none', 'Not paid'],
                ['full', 'Full'],
                ['part', 'Part'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPayType(id)}
                className={`py-2.5 rounded-lg text-xs font-bold border cursor-pointer ${payType === id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {payType === 'part' && (
            <Field label="Amount (₹)">
              <input className={inputCls} type="number" inputMode="decimal" min="0" step="any" value={payAmt} onChange={(e) => setPayAmt(e.target.value)} autoFocus />
            </Field>
          )}
          {payType !== 'none' && (
            <Field label="Paid by">
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  ['cash', 'Cash'],
                  ['upi', 'UPI'],
                  ['bank', 'Bank'],
                  ['cheque', 'Cheque'],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPayMode(id)}
                    className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${payMode === id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {payType !== 'none' && (
            <CashAccountSelect mode={payMode} value={payCashAccountId} onChange={setPayCashAccountId} label="Paid from (Cash & Bank)" />
          )}
          {payType !== 'none' && total - paidNow > 0.009 && (
            <InfoBox>
              Remaining <b>{formatINR(total - paidNow, false)}</b> goes to {supplier.name.trim() || 'the supplier'}'s account (to pay).
            </InfoBox>
          )}
        </Sheet>
      )}
    </div>
  );
};

const PurchaseItemPicker: React.FC<{
  exclude: string[];
  rateFor: (id: string) => number;
  lastRate: Map<string, number>;
  onClose: () => void;
  onPick: (id: string) => void;
}> = ({ exclude, rateFor, lastRate, onClose, onPick }) => {
  const { items } = useInventory();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'raw' | 'low'>('all');
  const [added, setAdded] = useState<string[]>([]);
  const list = items
    .filter((i) => {
      if (filter === 'raw' && i.type !== 'raw_material') return false;
      if (filter === 'low' && !(getItemQuantity(i) <= (i.minStock || 0))) return false;
      const s = q.trim().toLowerCase();
      return !s || i.name.toLowerCase().includes(s) || (i.sku || '').toLowerCase().includes(s);
    })
    .sort((a, b) => (a.type === 'raw_material' ? 0 : 1) - (b.type === 'raw_material' ? 0 : 1) || a.name.localeCompare(b.name))
    .slice(0, 60);
  return (
    <Sheet
      open
      onClose={onClose}
      tone="sky"
      icon={Search}
      title="Add item"
      footer={
        <PrimaryButton tone="indigo" onClick={onClose}>
          Done{added.length ? ` (${added.length} added)` : ''}
        </PrimaryButton>
      }
    >
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input className={inputCls + ' pl-9'} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search items…" autoFocus />
      </div>
      <div className="flex gap-1.5">
        {(
          [
            ['all', 'All'],
            ['raw', 'Raw Material'],
            ['low', '⚠ Low stock'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={`px-3 py-1.5 rounded-full text-[11px] font-bold border cursor-pointer ${filter === id ? 'bg-slate-900 text-white border-slate-900' : id === 'low' ? 'bg-white text-rose-700 border-rose-200' : 'bg-white text-slate-600 border-slate-300'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-[50vh] overflow-y-auto">
        {list.length === 0 ? (
          <div className="p-4 text-center text-xs text-slate-400">No items found.</div>
        ) : (
          list.map((i) => {
            const isAdded = exclude.includes(i.id) || added.includes(i.id);
            const low = getItemQuantity(i) <= (i.minStock || 0);
            const lr = lastRate.get(i.id);
            return (
              <button
                key={i.id}
                type="button"
                disabled={isAdded}
                onClick={() => {
                  onPick(i.id);
                  setAdded((a) => [...a, i.id]);
                }}
                className="w-full text-left px-3 py-2.5 flex items-center gap-2 hover:bg-slate-50 cursor-pointer disabled:cursor-default"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-800 truncate">{i.name}</div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {i.category ? `${i.category} · ` : ''}Stock {getItemQuantity(i)} {i.unit}
                    {low ? ' · ⚠ low' : ''}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] text-slate-500">{lr !== undefined ? `₹${lr} last` : rateFor(i.id) ? `₹${rateFor(i.id)}` : ''}</div>
                  <div className={`text-[11px] font-bold ${isAdded ? 'text-slate-400' : 'text-sky-700'}`}>{isAdded ? '✓ Added' : '＋ Add'}</div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </Sheet>
  );
};
