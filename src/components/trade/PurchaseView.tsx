import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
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
  Link2,
  MoreVertical,
  UserPlus,
  X,
  Loader2,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { mirrorPaymentsToCashBank, syncCashEntryFromPayment } from '../../hooks/useCashBank';
import { CashAccountSelect } from '../cashbank/CashAccountSelect';
import { useInventory } from '../../context/InventoryContext';
import { useTrade, PurchaseLineInput } from '../../context/TradeContext';
import { buildSupplierSummaries, SupplierSummary } from './supplierKhata';
import { getCustomerKey } from './customerKhata';
import { MakePaymentsPage } from './MakePaymentsPage';
import { useUnifiedParties } from '../../hooks/useUnifiedParties';
import {
  canCreatePartyRole,
  canLinkRolePair,
  findCrossRoleNameConflict,
  findMatchingUnifiedParty,
  findUnifiedPartyForAccount,
  formatUnifiedPartyBalance,
  getSupplierAccountId,
  PARTY_ROLE_LABELS,
  personNameKey,
  personPhoneKey,
  searchAndOrderUnifiedParties,
  UnifiedParty,
} from './partyDirectory';
import { UnifiedPartyOptionRow } from './UnifiedPartyOptionRow';
import { DuplicateNameDot, LinkAccountSheet, NameConflictBox } from './LinkAccountSheet';
import { MergedPartyPage } from './MergedPartyPage';
import { usePartyNavigation } from '../../context/PartyNavigationContext';
import { PartyInfo, PaymentEntry, PaymentMode, Purchase, PurchaseReturn } from '../../types/inventory';
import { getItemQuantity } from '../../utils/itemResolver';
import { newId, calcLine, formatINR, formatINRShort, GST_RATES, moneyPosition, round2, sumLines, todayISODate, weightedAverageCost } from '../../utils/tradeMath';
import { purchaseOrderPdf, purchaseReturnPdf, purchaseFileName, purchaseTitle, StatementDateRange, supplierStatementPdf, SupplierStatementRow } from '../../utils/tradeDocuments';
import { shareOrDownloadPdf } from '../../utils/tradePdf';
import { ShareStatementSheet } from './ShareStatementSheet';
import {
  PO_PAY_STATUS as PAY,
  PO_STATUS as STATUS,
  EditSupplierSheet,
  NewPurchasePage,
  PoMenuItem,
  PurchaseDetailPage,
  PurchaseItemPicker,
  PurchaseReturnDetailSheet as ReturnDetailSheet,
  billDateOf,
  isPoLate,
  poBillNo,
  poDayKey,
  poToLocalDayKey as toLocalDayKey,
} from './PurchaseSubViews';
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
  useBackClose,
  useToast,
  fmtDate,
  fmtDateTime,
  OpeningBalanceField,
} from './TradeUI';

type PurchaseTab = 'orders' | 'suppliers';
type Filter = 'all' | 'open' | 'late' | 'unpaid' | 'received' | 'cancelled' | 'returns';

type PurchaseFeedEntry =
  | { type: 'po'; data: Purchase; timestamp: string; dayKey: string }
  | { type: 'return'; data: PurchaseReturn; timestamp: string; dayKey: string };

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

// Newest day first, then newest entry first inside a day.
const cmpFeed = (a: { dayKey: string; timestamp: string }, b: { dayKey: string; timestamp: string }): number =>
  a.dayKey !== b.dayKey
    ? a.dayKey < b.dayKey
      ? 1
      : -1
    : (new Date(b.timestamp).getTime() || 0) - (new Date(a.timestamp).getTime() || 0);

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
  const [nestedPurchaseParty, setNestedPurchaseParty] = useState<UnifiedParty | null>(null);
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
  const supplierList = useMemo<SupplierSummary[]>(
    () => buildSupplierSummaries(purchases, trade.savedSuppliers || []),
    [purchases, trade.savedSuppliers]
  );

  const {
    parties: unifiedParties,
    duplicateAccountKeys,
    loaded: unifiedLoaded,
  } = useUnifiedParties({
    enabled: activeTab === 'suppliers' || Boolean(supplierKey),
    supplierList,
    showSupplierAmounts: showPrices,
  });

  const { pendingTarget, clearPendingTarget } = usePartyNavigation();
  useEffect(() => {
    if (!pendingTarget || pendingTarget.role !== 'supplier') return;
    const match = supplierList.find(
      (s) =>
        s.key === pendingTarget.navKey ||
        (s.savedId && s.savedId === pendingTarget.accountId)
    );
    if (match) {
      setSupplierKey(match.key);
      clearPendingTarget();
    } else if (trade.purchasesFullyLoaded) {
      setSupplierKey(pendingTarget.navKey);
      clearPendingTarget();
    }
  }, [pendingTarget, supplierList, trade.purchasesFullyLoaded, clearPendingTarget]);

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
      <>
        {nestedPurchaseParty && (
          <div className="space-y-3.5 max-w-5xl mx-auto pb-28 overflow-x-clip">
            <MergedPartyPage
              party={nestedPurchaseParty}
              backLabel="New purchase"
              onBack={() => setNestedPurchaseParty(null)}
            />
          </div>
        )}
        <div className={nestedPurchaseParty ? 'hidden' : undefined}>
          <NewPurchasePage
            lowStock={newOpen === 'lowstock'}
            initialSupplier={selectedSupplier ? { name: selectedSupplier.name, phone: selectedSupplier.phone, gstin: '', address: '' } : undefined}
            supplierList={supplierList}
            purchases={purchases}
            showPrices={showPrices}
            onOpenParty={(p) => setNestedPurchaseParty(p)}
            onClose={() => {
              setNestedPurchaseParty(null);
              setNewOpen(null);
            }}
            onSaved={(po, warning) => {
              setNestedPurchaseParty(null);
              setSavedPrompt({ id: po.id, supplier: po.supplier.name, total: po.grandTotal, warning });
            }}
          />
        </div>
      </>
    );
  }

  const matchedSupplierParty = selectedSupplier
    ? findUnifiedPartyForAccount(unifiedParties, {
        role: 'supplier',
        key: selectedSupplier.key,
        savedId: selectedSupplier.savedId,
      })
    : null;
  const isMergedSupplier = Boolean(selectedSupplier && unifiedLoaded && matchedSupplierParty && matchedSupplierParty.roles.length >= 2);

  return (
    <div className={`space-y-3.5 ${isMergedSupplier ? 'max-w-5xl' : 'max-w-[900px]'} mx-auto pb-28 overflow-x-clip`}>
      {selectedSupplier ? (
        !unifiedLoaded ? (
          <div className="py-16 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" />
          </div>
        ) : isMergedSupplier && matchedSupplierParty ? (
          <MergedPartyPage
            party={matchedSupplierParty}
            primaryRole="supplier"
            backLabel="Suppliers"
            onBack={() => setSupplierKey(null)}
          />
        ) : (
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
        )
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
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className="text-[15px] font-semibold text-slate-900 leading-snug" style={CLAMP_2_LINES}>{s.name}</div>
                          {duplicateAccountKeys.has(`supplier:${s.key}`) && <DuplicateNameDot />}
                        </div>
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
          showPrices={showPrices}
          supplierList={supplierList}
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


// ---------------------------------------------------------------------------
// Edit Purchase Order
// ---------------------------------------------------------------------------
const EDIT_SUPPLIER_TAG_CLS: Record<'rose' | 'amber' | 'emerald' | 'neutral', string> = {
  rose: 'bg-rose-50 text-rose-700 border-rose-200',
  amber: 'bg-amber-50 text-amber-700 border-amber-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  neutral: 'bg-slate-100 text-slate-600 border-slate-200',
};

const formatEditBillDate = (iso: string): string => {
  if (!iso) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

export const EditPurchaseSheet: React.FC<{
  po: Purchase;
  showPrices?: boolean;
  supplierList?: SupplierSummary[];
  onClose: () => void;
  onSaved: (p: Purchase) => void;
}> = ({ po, showPrices: showPricesProp, supplierList: supplierListProp, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { permissions } = useAuth();
  const { purchases, savedSuppliers, editPurchase, editPurchaseBill } = useTrade();
  useBackClose(true, onClose);

  const showPrices = showPricesProp ?? permissions.canViewCostPerUnit;
  const isBill = po.status === 'received';
  const firstReceipt = (po.receipts || [])[0];

  const [supplier, setSupplier] = useState<PartyInfo>(() => ({
    name: po.supplier.name,
    phone: po.supplier.phone || '',
    gstin: po.supplier.gstin || '',
    address: po.supplier.address || '',
  }));
  const [pickedParty, setPickedParty] = useState<UnifiedParty | null>(null);
  const [supDropdownOpen, setSupDropdownOpen] = useState(false);
  const [supQuery, setSupQuery] = useState('');
  const supDropdownRef = useRef<HTMLDivElement>(null);
  const supSearchRef = useRef<HTMLInputElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);

  const [rows, setRows] = useState<Row[]>(() =>
    po.lines.map((l) => ({
      key: rowKey(),
      itemId: l.itemId,
      quantity: String(l.quantity),
      rate: String(l.rate || ''),
    }))
  );
  const [pickerTarget, setPickerTarget] = useState<null | { mode: 'add' } | { mode: 'replace'; rowKey: string }>(null);

  const [expected, setExpected] = useState(po.expectedDate || '');
  const [billNo, setBillNo] = useState(firstReceipt?.billNumber || '');
  const [billDate, setBillDate] = useState(firstReceipt?.billDate || '');
  const [notes, setNotes] = useState(po.notes || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveSupplierList = useMemo(
    () => supplierListProp || buildSupplierSummaries(purchases, savedSuppliers || []),
    [supplierListProp, purchases, savedSuppliers]
  );

  const { parties: unifiedParties, allAccounts } = useUnifiedParties({
    supplierList: effectiveSupplierList,
    showSupplierAmounts: showPrices,
  });

  const supMatches = useMemo(
    () => searchAndOrderUnifiedParties(unifiedParties, supQuery, 'purchase', 30),
    [unifiedParties, supQuery]
  );

  const matchedParty = useMemo(
    () =>
      pickedParty && personNameKey(pickedParty.name) === personNameKey(supplier.name)
        ? pickedParty
        : findMatchingUnifiedParty(unifiedParties, supplier.name, supplier.phone, 'supplier'),
    [pickedParty, unifiedParties, supplier.name, supplier.phone]
  );

  const supplierNameConflict = useMemo(() => {
    const nm = supplier.name.trim();
    const nk = personNameKey(nm);
    if (!nk) return null;
    if (personNameKey(po.supplier?.name) === nk) return null;
    const isExistingSupplier =
      Boolean(pickedParty?.hasSupplier && pickedParty.nameKey === nk) ||
      effectiveSupplierList.some((s) => personNameKey(s.name) === nk) ||
      savedSuppliers.some((s) => s.nameKey === nk);
    if (isExistingSupplier) return null;
    return findCrossRoleNameConflict(nm, allAccounts);
  }, [supplier.name, po.supplier?.name, pickedParty, effectiveSupplierList, savedSuppliers, allAccounts]);

  useEffect(() => {
    if (!supDropdownOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (supDropdownRef.current && !supDropdownRef.current.contains(e.target as Node)) {
        setSupDropdownOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSupDropdownOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [supDropdownOpen]);

  const lastRate = useMemo(() => {
    const map = new Map<string, number>();
    const sortedPurchases = [...purchases]
      .filter((p) => p.status !== 'cancelled')
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    for (const p of sortedPurchases) {
      for (const l of p.lines) {
        if (!map.has(l.itemId) && l.rate > 0) map.set(l.itemId, l.rate);
      }
    }
    return map;
  }, [purchases]);

  const rateFor = (id: string) => {
    const it = items.find((i) => i.id === id);
    return lastRate.get(id) ?? (it?.unitCost || 0);
  };

  const fmtMoney = (n: number) => formatINR(round2(n), Math.abs(round2(n) % 1) > 0.004);

  const supplierTag = useMemo<{ text: string; tone: 'rose' | 'amber' | 'emerald' | 'neutral' } | null>(() => {
    if (!supplier.name.trim()) return null;
    if (!matchedParty) return null;
    const roleLabel = matchedParty.roles.map((r) => PARTY_ROLE_LABELS[r]).join(' + ');
    const badge = formatUnifiedPartyBalance(matchedParty, fmtMoney);
    if (!badge) return { text: roleLabel, tone: 'neutral' };
    if (matchedParty.roles.length === 1) {
      return { text: `${roleLabel} · ${badge.text}`, tone: badge.tone };
    }
    return { text: `${roleLabel} · ${badge.text.replace(/^Net · /, '')}`, tone: badge.tone };
  }, [supplier.name, matchedParty]);

  const computed = rows.map((r) => {
    const item = items.find((i) => i.id === r.itemId);
    const fallbackLine = po.lines.find((l) => l.itemId === r.itemId);
    return {
      r,
      item,
      fallbackLine,
      ...calcLine({ quantity: Number(r.quantity) || 0, rate: Number(r.rate) || 0 }),
    };
  });
  const totals = sumLines(computed.filter((c) => c.item || c.r.itemId));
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

  const submit = async () => {
    setError(null);
    if (!supplier.name.trim()) return setError('Enter the supplier name.');
    if (supplierNameConflict) return setError(supplierNameConflict.message);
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

  const activeDateValue = isBill ? billDate : expected;
  const formattedDate = formatEditBillDate(activeDateValue);

  return (
    <div className="fixed inset-0 z-[55] bg-white flex flex-col h-[100dvh]">
      {/* Header */}
      <header className="shrink-0 bg-white border-b border-slate-200 px-3 sm:px-5 py-2.5">
        <div className="max-w-5xl mx-auto flex items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back"
            className="w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-700 cursor-pointer shrink-0 transition"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] sm:text-base font-extrabold text-slate-900 leading-tight truncate">
              {isBill ? 'Edit purchase' : 'Edit PO'}
            </h1>
            <div className="text-[11px] font-semibold text-slate-500 leading-tight truncate mt-0.5">
              {po.poNumber}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 hover:text-slate-900 cursor-pointer shrink-0 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Scrollable Body */}
      <main className="flex-1 overflow-y-auto bg-slate-100">
        <div className="max-w-5xl mx-auto p-3 sm:p-5 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] md:items-start gap-3 md:gap-4 pb-6">
          {/* Left column: Details card */}
          <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 shadow-2xs">
            {/* Supplier row + inline dropdown */}
            <div ref={supDropdownRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setSupDropdownOpen((open) => {
                    const next = !open;
                    if (next) setSupQuery('');
                    return next;
                  });
                }}
                className={`w-full min-h-[44px] px-3.5 py-2 flex items-center gap-2.5 text-left cursor-pointer rounded-t-2xl transition ${
                  supDropdownOpen ? 'bg-indigo-50/50' : 'hover:bg-slate-50/80'
                }`}
              >
                <span className="w-20 shrink-0 text-xs font-medium text-slate-500">Supplier</span>
                <div className="flex-1 min-w-0 flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                  <span className={`text-sm font-bold text-right break-words leading-snug ${supplier.name.trim() ? 'text-slate-900' : 'text-slate-400 font-normal'}`}>
                    {supplier.name.trim() || 'Select supplier'}
                  </span>
                  {supplierTag && (
                    <span
                      className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[10px] font-semibold leading-none whitespace-nowrap shrink-0 ${EDIT_SUPPLIER_TAG_CLS[supplierTag.tone]}`}
                    >
                      {supplierTag.text}
                    </span>
                  )}
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${supDropdownOpen ? 'rotate-180 text-indigo-600' : ''}`}
                />
              </button>
              {supplierNameConflict && (
                <div className="px-3.5 py-2 border-t border-slate-100">
                  <NameConflictBox conflict={supplierNameConflict} onBeforeOpen={onClose} />
                </div>
              )}

              {supDropdownOpen && (
                <div className="border-t border-slate-200 bg-slate-50/70">
                  <div className="p-2 border-b border-slate-200/80 bg-white">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        ref={supSearchRef}
                        type="text"
                        autoFocus
                        value={supQuery}
                        onChange={(e) => setSupQuery(e.target.value)}
                        placeholder="Search or type supplier…"
                        className="w-full pl-8 pr-7 py-1.5 text-xs sm:text-sm rounded-lg border border-slate-200 bg-slate-50 focus:bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      {supQuery && (
                        <button
                          type="button"
                          onClick={() => {
                            setSupQuery('');
                            supSearchRef.current?.focus();
                          }}
                          aria-label="Clear search"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 bg-white">
                    {supMatches.length === 0 ? (
                      <div className="px-3.5 py-3 text-xs text-slate-400 text-center">No matching people</div>
                    ) : (
                      supMatches.map((p) => (
                        <UnifiedPartyOptionRow
                          key={p.id}
                          party={p}
                          formatMoney={fmtMoney}
                          hoverTone="sky"
                          onSelect={(picked) => {
                            setPickedParty(picked);
                            setSupplier({
                              name: picked.name,
                              phone: picked.phone || '',
                              gstin: picked.gstin || '',
                              address: picked.address || '',
                            });
                            setSupDropdownOpen(false);
                            setError(null);
                          }}
                        />
                      ))
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const typed = supQuery.trim();
                      if (!typed) {
                        supSearchRef.current?.focus();
                        return;
                      }
                      setPickedParty(null);
                      setSupplier((prev) => ({ ...prev, name: typed }));
                      setSupDropdownOpen(false);
                      setError(null);
                    }}
                    className="w-full px-3.5 py-2.5 border-t border-slate-200 bg-slate-50 hover:bg-indigo-50 text-indigo-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <UserPlus className="w-3.5 h-3.5 shrink-0" />
                    <span>{supQuery.trim() ? `+ New supplier "${supQuery.trim()}"` : '+ New supplier'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Phone */}
            <label className="min-h-[44px] px-3.5 py-2 flex items-center gap-2.5">
              <span className="w-20 shrink-0 text-xs font-medium text-slate-500">Phone</span>
              <input
                type="tel"
                inputMode="tel"
                value={supplier.phone || ''}
                onChange={(e) => setSupplier({ ...supplier, phone: e.target.value })}
                placeholder="Optional"
                className="flex-1 min-w-0 text-right text-sm font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal bg-transparent focus:outline-none"
              />
            </label>

            {/* Bill no. (for received bills) */}
            {isBill && (
              <label className="min-h-[44px] px-3.5 py-2 flex items-center gap-2.5">
                <span className="w-20 shrink-0 text-xs font-medium text-slate-500">Bill no.</span>
                <input
                  type="text"
                  value={billNo}
                  onChange={(e) => setBillNo(e.target.value)}
                  placeholder="Optional"
                  className="flex-1 min-w-0 text-right text-sm font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal bg-transparent focus:outline-none"
                />
              </label>
            )}

            {/* Bill date (or Expected date for non-received PO) */}
            <div
              onClick={() => {
                try {
                  dateInputRef.current?.showPicker?.();
                } catch {
                  // Fallback handled by overlay input
                }
              }}
              className="relative min-h-[44px] px-3.5 py-2 flex items-center gap-2.5 cursor-pointer hover:bg-slate-50/70 transition"
            >
              <span className="w-20 shrink-0 text-xs font-medium text-slate-500">
                {isBill ? 'Bill date' : 'Expected'}
              </span>
              <span className={`flex-1 min-w-0 text-right text-sm ${formattedDate ? 'font-semibold text-slate-900' : 'text-slate-400'}`}>
                {formattedDate || 'Optional'}
              </span>
              <input
                ref={dateInputRef}
                type="date"
                aria-label={isBill ? 'Bill date' : 'Expected date'}
                value={activeDateValue}
                onChange={(e) => (isBill ? setBillDate(e.target.value) : setExpected(e.target.value))}
                className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
              />
            </div>

            {/* Notes */}
            <label className="min-h-[44px] px-3.5 py-2 flex items-center gap-2.5 rounded-b-2xl">
              <span className="w-20 shrink-0 text-xs font-medium text-slate-500">Notes</span>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional"
                className="flex-1 min-w-0 text-right text-sm font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal bg-transparent focus:outline-none"
              />
            </label>
          </div>

          {/* Right column: Items card + validation error */}
          <div className="space-y-3 min-w-0">
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
              <table className="w-full table-fixed text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-2 pl-3 pr-1">Item</th>
                    <th className="py-2 px-1 text-right w-[52px] sm:w-[68px]">Qty</th>
                    <th className="py-2 px-1 text-right w-[68px] sm:w-[82px]">Rate</th>
                    <th className="py-2 px-1 text-right w-[68px] sm:w-[86px]">Amount</th>
                    <th className="py-2 pr-2 w-[28px] sm:w-[32px]" aria-label="Remove" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {computed.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-5 px-3 text-center text-xs text-slate-400">
                        No items added
                      </td>
                    </tr>
                  ) : (
                    computed.map(({ r, item, fallbackLine, amount }) => {
                      const returned = isBill ? returnedOf(r.itemId) : 0;
                      const belowReturned = isBill && returned > 0 && (Number(r.quantity) || 0) < returned - 1e-9;
                      const displayName = item?.name || fallbackLine?.itemName || '';
                      return (
                        <tr key={r.key}>
                          <td className="py-2.5 pl-3 pr-1 align-middle">
                            <button
                              type="button"
                              disabled={returned > 0}
                              onClick={() => setPickerTarget({ mode: 'replace', rowKey: r.key })}
                              className={`text-left w-full text-xs sm:text-sm font-bold leading-snug break-words rounded px-1 -mx-1 py-0.5 transition ${
                                returned > 0
                                  ? 'text-slate-900 cursor-default'
                                  : displayName
                                  ? 'text-slate-900 hover:bg-slate-100 cursor-pointer'
                                  : 'text-indigo-600 hover:bg-indigo-50 cursor-pointer'
                              }`}
                            >
                              {displayName || 'Select item'}
                            </button>
                            {returned > 0 && (
                              <div className={`text-[10px] font-semibold mt-0.5 ${belowReturned ? 'text-rose-600' : 'text-amber-700'}`}>
                                min {returned}
                              </div>
                            )}
                          </td>

                          <td className="py-2 px-1 align-middle text-right">
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              aria-label={`Quantity for ${displayName || 'item'}`}
                              value={r.quantity}
                              onChange={(e) => update(r.key, { quantity: e.target.value })}
                              placeholder="0"
                              className={`w-full px-1 sm:px-1.5 py-1.5 text-right text-xs font-semibold rounded-lg border tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                                belowReturned ? 'border-rose-400 bg-rose-50 text-rose-900' : 'border-slate-300 bg-white text-slate-900'
                              }`}
                            />
                          </td>

                          <td className="py-2 px-1 align-middle text-right">
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="any"
                              aria-label={`Rate for ${displayName || 'item'}`}
                              value={r.rate}
                              onChange={(e) => update(r.key, { rate: e.target.value })}
                              placeholder="0"
                              className="w-full px-1 sm:px-1.5 py-1.5 text-right text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                          </td>

                          <td className="py-2.5 px-1 align-middle text-right font-mono font-bold text-xs sm:text-sm text-slate-900 tabular-nums whitespace-nowrap">
                            {fmtMoney(amount)}
                          </td>

                          <td className="py-2 pr-2 align-middle text-right">
                            <button
                              type="button"
                              disabled={rows.length <= 1 || returned > 0}
                              onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                              aria-label="Remove item"
                              className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-25 disabled:cursor-not-allowed transition"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>

              <button
                type="button"
                onClick={() => setPickerTarget({ mode: 'add' })}
                className="w-full py-2.5 px-3.5 border-t border-slate-100 text-left text-xs sm:text-sm font-bold text-indigo-700 hover:bg-slate-50 cursor-pointer transition"
              >
                + Add item
              </button>
            </div>

            <ErrorBox message={error} />
          </div>
        </div>
      </main>

      {/* Fixed Full-Width Bottom Bar */}
      <footer
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        className="shrink-0 bg-white border-t border-slate-200 px-3 sm:px-5 pt-3 shadow-[0_-6px_16px_rgba(0,0,0,0.05)] z-20"
      >
        <div className="max-w-5xl mx-auto flex items-center gap-4">
          <div className="shrink-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 leading-none">
              Total
            </div>
            <div className="text-lg sm:text-xl font-black font-mono tabular-nums text-slate-900 mt-1 leading-none">
              {fmtMoney(totals.grandTotal)}
            </div>
          </div>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="flex-1 py-3 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm shadow-sm cursor-pointer active:scale-[0.99] transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isBill ? 'Save changes' : 'Save Purchase Order'}
          </button>
        </div>
      </footer>

      {pickerTarget && (
        <PurchaseItemPicker
          title={pickerTarget.mode === 'replace' ? 'Change item' : 'Add item'}
          singleSelect={pickerTarget.mode === 'replace'}
          exclude={
            pickerTarget.mode === 'replace'
              ? rows.filter((x) => x.key !== pickerTarget.rowKey && x.itemId).map((x) => x.itemId)
              : rows.filter((x) => x.itemId).map((x) => x.itemId)
          }
          rateFor={rateFor}
          lastRate={lastRate}
          onClose={() => setPickerTarget(null)}
          onPick={(id) => {
            if (pickerTarget.mode === 'replace') {
              const it = items.find((i) => i.id === id);
              update(pickerTarget.rowKey, { itemId: id, rate: String((lastRate.get(id) ?? it?.unitCost) || '') });
              setPickerTarget(null);
            } else {
              setRows((rs) => [...rs, { key: rowKey(), itemId: id, quantity: '', rate: String(rateFor(id) || '') }]);
            }
          }}
        />
      )}
    </div>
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
  const { role, permissions } = useAuth();
  const { showActionToast } = useInventory();
  const { loadAllTrade, purchasesFullyLoaded, createCustomer } = useTrade();
  useEffect(() => {
    loadAllTrade();
  }, [loadAllTrade]);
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

  const {
    allAccounts,
    links: partyLinks,
    linkAccounts,
  } = useUnifiedParties({ showSupplierAmounts: showPrices });

  const canLinkCustomer = canLinkRolePair('supplier', 'customer', role, permissions);

  const totalBought = live.reduce((a, p) => a + (p.grandTotal || 0), 0);
  const toPay = Math.round((live.reduce((a, p) => a + moneyPosition(p).balance, 0) - supplier.openingDue) * 100) / 100;
  const totalPaid = live.reduce((a, p) => a + moneyPosition(p).netPaid, 0);
  const hasPhone = (supplier.phone || '').replace(/\D/g, '').length >= 6;
  const [sharing, setSharing] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const [linkCustomerOpen, setLinkCustomerOpen] = useState(false);
  const [pendingShare, setPendingShare] = useState<StatementDateRange | null>(null);

  const runShareStatement = async (range: StatementDateRange) => {
    if (sharing) return;
    setSharing(true);
    try {
      const safeName = supplier.name.replace(/\s+/g, '_') || 'Supplier';
      const blob = supplierStatementPdf({
        supplierName: supplier.name,
        rows: rows.map((r) => ({
          ...r.stmt,
          date: r.date,
          credit: r.bill || 0,
          debit: r.paid || 0,
          owed: r.bal,
        })),
        dateRange: range,
      });
      await shareOrDownloadPdf(
        blob,
        `Statement_${safeName}.pdf`,
        `${supplier.name} — Statement`,
        'share'
      );
      setStatementOpen(false);
    } catch {
      /* cancelled or failed share: nothing to do */
    } finally {
      setSharing(false);
    }
  };

  useEffect(() => {
    if (!pendingShare || !purchasesFullyLoaded) return;
    const range = pendingShare;
    setPendingShare(null);
    void runShareStatement(range);
  }, [pendingShare, purchasesFullyLoaded, supplier.name, rows]);

  const shareStatement = (range: StatementDateRange) => {
    if (!purchasesFullyLoaded) {
      loadAllTrade();
      setPendingShare(range);
      return;
    }
    void runShareStatement(range);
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
            <div className="text-base sm:text-lg font-black text-slate-900 leading-snug break-words">{supplier.name}</div>
            {supplier.phone && <div className="text-xs text-slate-500 mt-0.5 break-words">{supplier.phone}</div>}
          </div>
          {onEdit && (
            <button type="button" onClick={onEdit} aria-label="Edit supplier" className="w-9 h-9 rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50 flex items-center justify-center shrink-0 cursor-pointer">
              <Pencil className="w-4 h-4" />
            </button>
          )}
          {showPrices && (
            <div className="text-right shrink-0 whitespace-nowrap">
              <div className={`text-[10px] font-bold uppercase tracking-wider ${toPay > 0.009 ? 'text-amber-700' : 'text-emerald-700'}`}>
                {toPay > 0.009 ? 'To pay' : toPay < -0.009 ? 'Refund due' : 'Settled'}
              </div>
              {Math.abs(toPay) > 0.009 && (
                <div className={`text-base font-black font-mono tabular-nums ${toPay > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{formatINR(Math.abs(toPay), false)}</div>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {hasPhone && (
            <a href={`tel:${supplier.phone.replace(/\s+/g, '')}`} className="flex-1 min-w-[78px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50">
              📞 Call
            </a>
          )}
          {canLinkCustomer && (
            <button
              type="button"
              onClick={() => setLinkCustomerOpen(true)}
              className="flex-1 min-w-[122px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer active:scale-95 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5 text-purple-600 shrink-0" />
              <span>Also a customer</span>
            </button>
          )}
          {canPay && showPrices && toPay > 0.009 && (
            <button type="button" onClick={onPay} className="flex-1 min-w-[116px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer active:scale-95 whitespace-nowrap">
              ₹ Pay supplier
            </button>
          )}
          {canCreate && (
            <button type="button" onClick={onNewPurchase} className="flex-1 min-w-[100px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white cursor-pointer active:scale-95 whitespace-nowrap">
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
            onClick={() => setStatementOpen(true)}
            disabled={sharing || Boolean(pendingShare)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold text-sky-700 bg-sky-50 hover:bg-sky-100 border border-sky-200 transition cursor-pointer active:scale-95 disabled:opacity-50"
          >
            <FileText className="w-4 h-4" />
            <span>{sharing || pendingShare ? 'Creating PDF…' : 'Share statement'}</span>
          </button>
        </div>
      )}

      <ShareStatementSheet
        open={statementOpen}
        onClose={() => {
          setPendingShare(null);
          setStatementOpen(false);
        }}
        tone="sky"
        entryDates={rows.map((r) => r.date)}
        busy={sharing || Boolean(pendingShare)}
        onShare={shareStatement}
      />

      {linkCustomerOpen && (
        <LinkAccountSheet
          title="Also a customer"
          source={{
            role: 'supplier',
            accountId: getSupplierAccountId(supplier),
            altKey: supplier.key,
            name: supplier.name,
          }}
          allowedRoles={['customer']}
          allAccounts={allAccounts}
          links={partyLinks}
          tone="sky"
          createActions={
            canLinkCustomer && canCreatePartyRole('customer', role, permissions)
              ? [
                  {
                    role: 'customer',
                    label: `Add ${supplier.name} as a customer`,
                    onCreateAndLink: async () => {
                      const cust = await createCustomer({
                        name: supplier.name,
                        phone: supplier.phone,
                        address: supplier.address,
                        gstin: supplier.gstin,
                      });
                      await linkAccounts(
                        {
                          role: 'supplier',
                          accountId: getSupplierAccountId(supplier),
                          altKey: supplier.key,
                          name: supplier.name,
                        },
                        {
                          role: 'customer',
                          accountId: cust.id,
                          altKey: getCustomerKey(cust),
                          name: cust.name,
                        }
                      );
                      showActionToast('Customer added', supplier.name, 'success');
                    },
                  },
                ]
              : []
          }
          onClose={() => setLinkCustomerOpen(false)}
          onLink={async (target) => {
            await linkAccounts(
              {
                role: 'supplier',
                accountId: getSupplierAccountId(supplier),
                altKey: supplier.key,
                name: supplier.name,
              },
              target
            );
            showActionToast('Accounts linked', `${supplier.name} · ${target.name}`, 'success');
          }}
        />
      )}
    </div>
  );
};


