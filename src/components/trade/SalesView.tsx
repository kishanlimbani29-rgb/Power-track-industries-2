import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ShoppingCart,
  Plus,
  Search,
  Wallet,
  Undo2,
  XCircle,
  Trash2,
  FileSpreadsheet,
  Eye,
  AlertTriangle,
  Camera,
  Pencil,
  MoreVertical,
  BatteryCharging,
  Receipt,
  UserPlus,
  Loader2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useInventory } from '../../context/InventoryContext';
import { useTrade } from '../../context/TradeContext';
import { PartyInfo, Sale, SalesReturn, SalesReturnCondition } from '../../types/inventory';
import { getItemQuantity } from '../../utils/itemResolver';
import {
  calcLine,
  formatINR,
  moneyPosition,
  round2,
  sumLines,
  todayISODate,
} from '../../utils/tradeMath';
import {
  saleInvoiceFileName,
  saleInvoicePdf,
  saleInvoiceTitle,
  salesReturnFileName,
  salesReturnPdf,
  salesReturnTitle,
} from '../../utils/tradeDocuments';
import { downloadExcelFile } from '../../utils/fileDownload';
import { formatShortDate } from '../../utils/numberFormat';
import { canChangeEntry, formatLockReason } from '../../utils/changeWindow';
import { NewSalePage } from './NewSalePage';
import { NewSalesReturnPage } from './NewSalesReturnPage';
import { buildCustomerAccounts, CustomerAccount, customerNameKey, customerPhoneKey, getCustomerKey } from './customerKhata';
import { CustomerAccountPage } from './CustomerAccountPage';
import { ReceivePaymentsPage } from './ReceivePaymentsPage';
import { CustomerReceivePaymentPage } from './CustomerReceivePaymentPage';
import { BatteryCheckView } from './BatteryCheckView';
import {
  Chip,
  ConfirmDialog,
  ErrorBox,
  Field,
  InfoBox,
  inputCls,
  qtyInputCls,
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

const PAY: Record<string, { label: string; tone: Tone }> = {
  unpaid: { label: 'Unpaid', tone: 'rose' },
  partly_paid: { label: 'Part paid', tone: 'amber' },
  paid: { label: 'Paid', tone: 'emerald' },
  refund_due: { label: 'Refund due', tone: 'amber' },
};

type SalesTab = 'invoices' | 'customers';
type StatusFilter = 'all' | 'unpaid' | 'part_paid' | 'paid' | 'cancelled' | 'returns';
type PeriodFilter = 'today' | '7d' | '30d' | 'this_month' | 'last_month' | 'all' | 'custom';
type CustomerSort = 'balance_due' | 'name' | 'total_bought' | 'last_sale';

// Customers page: remember the last sort the user picked on this device.
const CUSTOMER_SORT_KEY = 'pt_customers_sort';
const CUSTOMER_SORTS: CustomerSort[] = ['balance_due', 'name', 'total_bought', 'last_sale'];
const readSavedCustomerSort = (): CustomerSort => {
  try {
    const v = localStorage.getItem(CUSTOMER_SORT_KEY);
    return v && (CUSTOMER_SORTS as string[]).includes(v) ? (v as CustomerSort) : 'balance_due';
  } catch {
    return 'balance_due';
  }
};

type SaleFeedEntry =
  | { type: 'sale'; data: Sale; timestamp: string; dayKey: string }
  | { type: 'return'; data: SalesReturn; timestamp: string; dayKey: string };

const toLocalDayKey = (iso?: string): string => {
  if (!iso) return todayISODate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return todayISODate();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const shiftDayKey = (daysOffset: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const monthBounds = (offsetMonths: number): { from: string; to: string } => {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() + offsetMonths, 1);
  const last = new Date(now.getFullYear(), now.getMonth() + offsetMonths + 1, 0);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { from: fmt(first), to: fmt(last) };
};

const formatDayHeading = (dayKey: string, todayKey: string, yesterdayKey: string): string => {
  if (dayKey === todayKey) return 'TODAY';
  if (dayKey === yesterdayKey) return 'YESTERDAY';
  const d = new Date(`${dayKey}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dayKey;
  return formatShortDate(d, true).toUpperCase();
};

const fmtMoney = (n: number): string => {
  const v = round2(n);
  return formatINR(v, v % 1 !== 0);
};

export const SalesView: React.FC<{ mode?: SalesTab }> = ({ mode = 'invoices' }) => {
  const { permissions, role, realUserUid } = useAuth();
  const { showActionToast } = useInventory();
  const trade = useTrade();
  const { sales, salesReturns, customerAdvances } = trade;
  const toast = useToast();

  // Top-level state
  const [search, setSearch] = useState('');
  // Sales page shows invoices; the Customers page (side menu) shows the customer khata list
  const activeTab: SalesTab = mode;
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (mode === 'customers') {
      trade.loadAllTrade();
    }
  }, [mode, trade.loadAllTrade]);

  // Invoices tab filters & pagination (50 at a time)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('30d');
  const [customFrom, setCustomFrom] = useState(() => shiftDayKey(-29));
  const [customTo, setCustomTo] = useState(() => todayISODate());
  const [visibleCount, setVisibleCount] = useState(50);

  // Customers tab sort & active Customer Account view
  const [customerSort, setCustomerSort] = useState<CustomerSort>(readSavedCustomerSort);
  const [selectedCustomerKey, setSelectedCustomerKey] = useState<string | null>(null);

  // Full-page New/Edit Sale, Battery Check & Modals / Sheets
  const [newSalePage, setNewSalePage] = useState<{
    initialCustomer?: PartyInfo | null;
    startWithPhoto?: boolean;
    editingSale?: Sale | null;
  } | null>(null);
  const [freeReturnPage, setFreeReturnPage] = useState<{ editingReturn?: SalesReturn | null } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [savedPrompt, setSavedPrompt] = useState<Sale | null>(null);
  const [returnDetail, setReturnDetail] = useState<SalesReturn | null>(null);
  const [receivePayOpen, setReceivePayOpen] = useState<{ customerKey?: string | null } | null>(null);
  const [batteryCheckOpen, setBatteryCheckOpen] = useState(false);
  const [fabMenuOpen, setFabMenuOpen] = useState(false);
  const [addCustomerOpen, setAddCustomerOpen] = useState(false);
  const [returnFor, setReturnFor] = useState<Sale | null>(null);
  const [cancelFor, setCancelFor] = useState<Sale | null>(null);
  const [deleteFor, setDeleteFor] = useState<Sale | null>(null);
  const [editReturnFor, setEditReturnFor] = useState<{ r: SalesReturn; sale: Sale } | null>(null);
  const [deleteReturnFor, setDeleteReturnFor] = useState<SalesReturn | null>(null);

  const menuRef = useRef<HTMLDivElement>(null);
  const ignoreNextPopRef = useRef(false);
  const newSaleBackRef = useRef<(() => void) | null>(null);
  const freeReturnBackRef = useRef<(() => void) | null>(null);
  const batteryCheckBackRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // Customer Account, New/Edit Sale & Battery Check full-page history support
  const handleOpenCustomer = useCallback((customerKey: string) => {
    setSelectedCustomerKey(customerKey);
    window.history.pushState({ view: 'customer_account', customerKey }, '');
  }, []);

  const handleCloseCustomer = useCallback(() => {
    setSelectedCustomerKey(null);
    if (window.history.state?.view === 'customer_account') {
      ignoreNextPopRef.current = true;
      window.history.back();
    }
  }, []);

  const handleOpenNewSale = useCallback(
    (opts?: {
      initialCustomer?: PartyInfo | null;
      startWithPhoto?: boolean;
      editingSale?: Sale | null;
    }) => {
      setNewSalePage({
        initialCustomer: opts?.initialCustomer ?? null,
        startWithPhoto: Boolean(opts?.startWithPhoto),
        editingSale: opts?.editingSale ?? null,
      });
      window.history.pushState({ view: 'new_sale' }, '');
    },
    []
  );

  const handleCloseNewSale = useCallback(() => {
    setNewSalePage(null);
    if (window.history.state?.view === 'new_sale') {
      ignoreNextPopRef.current = true;
      window.history.back();
    }
  }, []);

  const handleOpenFreeReturn = useCallback((opts?: { editingReturn?: SalesReturn | null }) => {
    setFreeReturnPage({ editingReturn: opts?.editingReturn ?? null });
    window.history.pushState({ view: 'new_sales_return' }, '');
  }, []);

  const handleCloseFreeReturn = useCallback(() => {
    setFreeReturnPage(null);
    if (window.history.state?.view === 'new_sales_return') {
      ignoreNextPopRef.current = true;
      window.history.back();
    }
  }, []);

  const handleOpenBatteryCheck = useCallback(() => {
    setBatteryCheckOpen(true);
    window.history.pushState({ view: 'battery_check' }, '');
  }, []);

  const handleCloseBatteryCheck = useCallback(() => {
    setBatteryCheckOpen(false);
    if (window.history.state?.view === 'battery_check') {
      ignoreNextPopRef.current = true;
      window.history.back();
    }
  }, []);

  const handleOpenReceivePayments = useCallback(
    (opts?: { customerKey?: string | null }) => {
      if (!permissions.canRecordPayments) return;
      setReceivePayOpen({ customerKey: opts?.customerKey ?? null });
      window.history.pushState({ view: 'receive_payments' }, '');
    },
    [permissions.canRecordPayments]
  );

  const handleCloseReceivePayments = useCallback(() => {
    setReceivePayOpen(null);
    if (window.history.state?.view === 'receive_payments') {
      ignoreNextPopRef.current = true;
      window.history.back();
    }
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      if (ignoreNextPopRef.current) {
        ignoreNextPopRef.current = false;
        return;
      }
      if (newSalePage && window.history.state?.view !== 'new_sale') {
        window.history.pushState({ view: 'new_sale' }, '');
        if (newSaleBackRef.current) {
          newSaleBackRef.current();
        } else {
          setNewSalePage(null);
        }
        return;
      }
      if (freeReturnPage && window.history.state?.view !== 'new_sales_return') {
        window.history.pushState({ view: 'new_sales_return' }, '');
        if (freeReturnBackRef.current) {
          freeReturnBackRef.current();
        } else {
          setFreeReturnPage(null);
        }
        return;
      }
      if (batteryCheckOpen && window.history.state?.view !== 'battery_check') {
        if (batteryCheckBackRef.current) {
          window.history.pushState({ view: 'battery_check' }, '');
          batteryCheckBackRef.current();
        } else {
          setBatteryCheckOpen(false);
        }
        return;
      }
      if (receivePayOpen && window.history.state?.view !== 'receive_payments') {
        setReceivePayOpen(null);
        return;
      }
      if (selectedCustomerKey && window.history.state?.view !== 'customer_account') {
        setSelectedCustomerKey(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [newSalePage, freeReturnPage, batteryCheckOpen, receivePayOpen, selectedCustomerKey]);

  // Reset pagination slice when filter/period/search changes
  useEffect(() => {
    setVisibleCount(50);
  }, [statusFilter, periodFilter, customFrom, customTo, search]);

  const detail = sales.find((s) => s.id === detailId) || null;
  const q = search.trim().toLowerCase();

  // Period bounds check
  const periodRange = useMemo(() => {
    const today = todayISODate();
    if (periodFilter === 'today') return { from: today, to: today };
    if (periodFilter === '7d') return { from: shiftDayKey(-6), to: today };
    if (periodFilter === '30d') return { from: shiftDayKey(-29), to: today };
    if (periodFilter === 'this_month') return monthBounds(0);
    if (periodFilter === 'last_month') return monthBounds(-1);
    if (periodFilter === 'custom') {
      const a = customFrom || '';
      const b = customTo || '';
      if (a && b && a > b) return { from: b, to: a };
      return { from: a, to: b };
    }
    return { from: '', to: '' };
  }, [periodFilter, customFrom, customTo]);

  const inPeriod = useCallback(
    (dayKey: string): boolean => {
      if (periodFilter === 'all') return true;
      if (periodRange.from && dayKey < periodRange.from) return false;
      if (periodRange.to && dayKey > periodRange.to) return false;
      return true;
    },
    [periodFilter, periodRange]
  );

  // Period-filtered & search-filtered sales and returns (used for tab badge, list, and dark summary bar)
  const matchingSales = useMemo(() => {
    return sales.filter((s) => {
      const dayKey = saleDayKey(s);
      if (!inPeriod(dayKey)) return false;
      if (q) {
        const hit =
          s.invoiceNumber.toLowerCase().includes(q) ||
          saleBillNo(s).toLowerCase().includes(q) ||
          s.customer.name.toLowerCase().includes(q) ||
          (s.customer.phone || '').toLowerCase().includes(q) ||
          s.lines.some((l) => l.itemName.toLowerCase().includes(q));
        if (!hit) return false;
      }
      if (statusFilter === 'returns') return false;
      if (statusFilter === 'cancelled') return s.status === 'cancelled';
      if (statusFilter === 'unpaid') return s.status !== 'cancelled' && moneyPosition(s).status === 'unpaid';
      if (statusFilter === 'part_paid') return s.status !== 'cancelled' && moneyPosition(s).status === 'partly_paid';
      if (statusFilter === 'paid') return s.status !== 'cancelled' && moneyPosition(s).status === 'paid';
      return true;
    });
  }, [sales, inPeriod, q, statusFilter]);

  const matchingReturns = useMemo(() => {
    if (statusFilter !== 'all' && statusFilter !== 'returns') return [];
    return salesReturns.filter((r) => {
      const dayKey = toLocalDayKey(r.date || r.createdAt);
      if (!inPeriod(dayKey)) return false;
      if (!q) return true;
      return (
        r.returnNumber.toLowerCase().includes(q) ||
        (r.returnNo || '').toLowerCase().includes(q) ||
        (r.invoiceNumber || '').toLowerCase().includes(q) ||
        r.customerName.toLowerCase().includes(q) ||
        r.lines.some((l) => l.itemName.toLowerCase().includes(q))
      );
    });
  }, [salesReturns, statusFilter, inPeriod, q]);

  const feedEntries = useMemo<SaleFeedEntry[]>(() => {
    const saleEntries: SaleFeedEntry[] = matchingSales.map((s) => ({
      type: 'sale',
      data: s,
      timestamp: s.createdAt,
      dayKey: saleDayKey(s),
    }));
    const retEntries: SaleFeedEntry[] = matchingReturns.map((r) => ({
      type: 'return',
      data: r,
      timestamp: r.createdAt || (r.date ? `${r.date}T12:00:00` : ''),
      dayKey: toLocalDayKey(r.date || r.createdAt),
    }));
    return [...saleEntries, ...retEntries].sort((a, b) => {
      // Newest bill date first; same day → highest bill no. first (like the bill book),
      // then entries without a bill no. (returns, unnumbered bills), newest entry first.
      if (a.dayKey !== b.dayKey) return a.dayKey < b.dayKey ? 1 : -1;
      const na = a.type === 'sale' ? saleBillNo(a.data) : '';
      const nb = b.type === 'sale' ? saleBillNo(b.data) : '';
      if (na && nb && na !== nb) return nb.localeCompare(na, undefined, { numeric: true, sensitivity: 'base' });
      if (na && !nb) return -1;
      if (!na && nb) return 1;
      const ta = new Date(a.timestamp).getTime() || 0;
      const tb = new Date(b.timestamp).getTime() || 0;
      return tb - ta;
    });
  }, [matchingSales, matchingReturns]);

  // Visible slice (50 at a time)
  const visibleFeed = useMemo(() => feedEntries.slice(0, visibleCount), [feedEntries, visibleCount]);

  // Day-grouped visible feed
  const dayGroups = useMemo(() => {
    const todayKey = todayISODate();
    const yesterdayKey = shiftDayKey(-1);
    const map = new Map<
      string,
      {
        dayKey: string;
        label: string;
        entries: SaleFeedEntry[];
        invoiceCount: number;
        returnCount: number;
        total: number;
        due: number;
      }
    >();

    for (const entry of visibleFeed) {
      let grp = map.get(entry.dayKey);
      if (!grp) {
        grp = {
          dayKey: entry.dayKey,
          label: formatDayHeading(entry.dayKey, todayKey, yesterdayKey),
          entries: [],
          invoiceCount: 0,
          returnCount: 0,
          total: 0,
          due: 0,
        };
        map.set(entry.dayKey, grp);
      }
      grp.entries.push(entry);
      if (entry.type === 'sale') {
        const s = entry.data;
        grp.invoiceCount += 1;
        if (s.status !== 'cancelled') {
          grp.total = round2(grp.total + (s.grandTotal || 0));
          grp.due = round2(grp.due + Math.max(0, moneyPosition(s).balance));
        }
      } else {
        grp.returnCount += 1;
      }
    }

    return Array.from(map.values());
  }, [visibleFeed]);

  // Summary bar totals for the selected period (always reflects matching sales + returns in period)
  const periodSummary = useMemo(() => {
    const liveSales = matchingSales.filter((s) => s.status !== 'cancelled');
    const total = round2(liveSales.reduce((acc, s) => acc + (s.grandTotal || 0), 0));
    const unpaid = round2(
      liveSales.reduce((acc, s) => acc + Math.max(0, moneyPosition(s).balance), 0)
    );
    // Also count returns in the selected period & search regardless of status chip unless status is returns-only
    const returnsSum = round2(
      salesReturns
        .filter((r) => {
          const dk = toLocalDayKey(r.date || r.createdAt);
          if (!inPeriod(dk)) return false;
          if (!q) return true;
          return (
            r.returnNumber.toLowerCase().includes(q) ||
            (r.returnNo || '').toLowerCase().includes(q) ||
            (r.invoiceNumber || '').toLowerCase().includes(q) ||
            r.customerName.toLowerCase().includes(q) ||
            r.lines.some((l) => l.itemName.toLowerCase().includes(q))
          );
        })
        .reduce((acc, r) => acc + (r.total || 0), 0)
    );
    const collected = round2(
      liveSales.reduce((acc, s) => acc + Math.max(0, (s.amountPaid || 0) - (s.refundedTotal || 0)), 0)
    );
    return {
      total,
      invoices: liveSales.length,
      collected,
      unpaid,
      returns: returnsSum,
    };
  }, [matchingSales, salesReturns, inPeriod, q]);

  // Customer Accounts (Khata) derived from all sales, payments, refunds, returns & advances
  const allCustomers = useMemo(
    () => buildCustomerAccounts(sales, salesReturns, customerAdvances, trade.savedCustomers),
    [sales, salesReturns, customerAdvances, trade.savedCustomers]
  );

  const filteredSortedCustomers = useMemo(() => {
    const list = allCustomers.filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q) ||
        c.sales.some((s) => s.invoiceNumber.toLowerCase().includes(q))
      );
    });
    return [...list].sort((a, b) => {
      if (customerSort === 'name') return a.name.localeCompare(b.name);
      if (customerSort === 'total_bought') return b.totalBought - a.totalBought || a.name.localeCompare(b.name);
      if (customerSort === 'last_sale') {
        const ta = new Date(a.lastSaleAt).getTime() || 0;
        const tb = new Date(b.lastSaleAt).getTime() || 0;
        return tb - ta || a.name.localeCompare(b.name);
      }
      // Default: Balance due descending
      return b.balanceDue - a.balanceDue || b.totalBought - a.totalBought || a.name.localeCompare(b.name);
    });
  }, [allCustomers, q, customerSort]);

  const totalToCollect = useMemo(
    () => round2(allCustomers.reduce((acc, c) => acc + Math.max(0, c.balanceDue), 0)),
    [allCustomers]
  );

  const totalAdvanceHeld = useMemo(
    () => round2(allCustomers.reduce((acc, c) => acc + Math.max(0, -c.balanceDue), 0)),
    [allCustomers]
  );

  const selectedCustomerAccount: CustomerAccount | null = useMemo(() => {
    if (!selectedCustomerKey) return null;
    return allCustomers.find((c) => c.key === selectedCustomerKey) || null;
  }, [allCustomers, selectedCustomerKey]);

  // Excel Export (keeps existing logic & columns)
  const exportExcel = () => {
    if (statusFilter === 'returns') {
      downloadExcelFile(
        matchingReturns.map((r) => ({
          'Document Type': 'Sales Return',
          'Return No.': r.returnNo?.trim() || r.returnNumber,
          Date: fmtDate(r.date || r.createdAt),
          'Against Invoice': r.freeReturn || !r.invoiceNumber ? '' : r.invoiceNumber,
          Customer: r.customerName,
          Items: r.lines.map((l) => `${l.itemName} x ${l.quantity}`).join(', '),
          Reason: r.reason,
          Condition: r.condition === 'good' ? 'Back to stock' : 'Damaged',
          'Credit Note (₹)': r.total,
          'Created by': r.createdByName || '',
        })),
        `powertrack_sales_returns_${todayISODate()}`,
        'Sales Returns'
      );
      return;
    }

    if (statusFilter === 'all' && matchingReturns.length > 0) {
      downloadExcelFile(
        feedEntries.map((item) => {
          if (item.type === 'sale') {
            const s = item.data;
            const pos = moneyPosition(s);
            return {
              'Document Type': 'Sale Invoice',
              'Doc No.': s.invoiceNumber,
              'Return No.': '',
              Date: fmtDate(saleBillDay(s) || s.createdAt),
              Customer: s.customer.name,
              Phone: s.customer.phone || '',
              Items: s.lines.map((l) => `${l.itemName} x ${l.quantity}`).join(', '),
              'Total (₹)': s.grandTotal,
              'Returns (₹)': s.returnsTotal || 0,
              'Paid (₹)': round2((s.amountPaid || 0) - (s.refundedTotal || 0)),
              'Balance (₹)': pos.balance,
              Status: s.status === 'cancelled' ? 'Cancelled' : 'Active',
              Payment: PAY[pos.status].label,
              'Created by': s.createdByName || '',
            };
          }
          const r = item.data;
          const isFree = Boolean(r.freeReturn || !r.invoiceNumber);
          return {
            'Document Type': 'Sales Return',
            'Doc No.': isFree ? '' : r.invoiceNumber,
            'Return No.': r.returnNo?.trim() || r.returnNumber,
            Date: fmtDate(r.date || r.createdAt),
            Customer: r.customerName,
            Phone: r.customerPhone || '',
            Items: r.lines.map((l) => `${l.itemName} x ${l.quantity}`).join(', '),
            'Total (₹)': -r.total,
            'Returns (₹)': r.total,
            'Paid (₹)': '',
            'Balance (₹)': '',
            Status: isFree ? '' : `Against ${r.invoiceNumber}`,
            Payment: 'Credit Note',
            'Created by': r.createdByName || '',
          };
        }),
        `powertrack_sales_and_returns_${todayISODate()}`,
        'Sales & Returns'
      );
      return;
    }

    downloadExcelFile(
      matchingSales.map((s) => {
        const pos = moneyPosition(s);
        return {
          'Invoice No.': s.invoiceNumber,
          Date: fmtDate(saleBillDay(s) || s.createdAt),
          Customer: s.customer.name,
          Phone: s.customer.phone || '',
          Items: s.lines.map((l) => `${l.itemName} x ${l.quantity}`).join(', '),
          'Total (₹)': s.grandTotal,
          'Returns (₹)': s.returnsTotal || 0,
          'Paid (₹)': round2((s.amountPaid || 0) - (s.refundedTotal || 0)),
          'Balance (₹)': pos.balance,
          Status: s.status === 'cancelled' ? 'Cancelled' : 'Active',
          Payment: PAY[pos.status].label,
          'Created by': s.createdByName || '',
        };
      }),
      `powertrack_sales_${todayISODate()}`,
      'Sales'
    );
  };

  const actions = (s: Sale, inDetail = false) => {
    const canEditThis = permissions.canEditSales && s.status !== 'cancelled';
    const canCancelThis =
      permissions.canCreateSales &&
      s.status !== 'cancelled' &&
      !(s.amountPaid > 0) &&
      !(s.returnsTotal > 0);
    const canDeleteThis = permissions.canDeleteSales;
    const hasBillChangePerm = canEditThis || canCancelThis || canDeleteThis;
    const changeCheck = hasBillChangePerm
      ? canChangeEntry(
          {
            createdByUid: s.createdBy,
            createdByName: s.createdByName,
            createdAt: s.createdAt,
          },
          realUserUid,
          permissions,
          role
        )
      : null;
    const billAllowed = changeCheck ? changeCheck.allowed : true;

    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-2">
          {!inDetail && (
            <SmallButton icon={Eye} onClick={() => setDetailId(s.id)}>
              Details
            </SmallButton>
          )}
          <PdfButtons
            build={() => saleInvoicePdf(s)}
            fileName={saleInvoiceFileName(s)}
            title={saleInvoiceTitle(s)}
            onError={(m) => toast.show('PDF failed', m, true)}
          />
          {canEditThis && billAllowed && (
            <SmallButton
              tone="indigo"
              onClick={() => {
                setDetailId(null);
                handleOpenNewSale({ editingSale: s });
              }}
            >
              ✎ Edit bill
            </SmallButton>
          )}
          {permissions.canCreateSalesReturn &&
            s.status !== 'cancelled' &&
            s.returnStatus !== 'fully_returned' && (
              <SmallButton tone="amber" icon={Undo2} onClick={() => setReturnFor(s)}>
                Return
              </SmallButton>
            )}
          {canCancelThis && billAllowed && (
            <SmallButton tone="rose" icon={XCircle} onClick={() => setCancelFor(s)}>
              Cancel
            </SmallButton>
          )}
          {canDeleteThis && billAllowed && (
            <SmallButton tone="rose" icon={Trash2} onClick={() => setDeleteFor(s)}>
              Delete
            </SmallButton>
          )}
        </div>
        {changeCheck && !changeCheck.allowed && (
          <div className="text-[11px] text-slate-400">
            {formatLockReason(changeCheck.reason)}
          </div>
        )}
        {changeCheck &&
          changeCheck.allowed &&
          role !== 'admin' &&
          changeCheck.timeLeftLabel && (
            <div className="text-[11px] text-slate-400">
              Can change for {changeCheck.timeLeftLabel} more
            </div>
          )}
      </div>
    );
  };

  // Menu items for the full-page bill (same permission rules as the old buttons)
  const billMenu = (s: Sale): { items: SaleMenuItem[]; note: string } => {
    const canEditThis = permissions.canEditSales && s.status !== 'cancelled';
    const canCancelThis =
      permissions.canCreateSales && s.status !== 'cancelled' && !(s.amountPaid > 0) && !(s.returnsTotal > 0);
    const canDeleteThis = permissions.canDeleteSales;
    const hasBillChangePerm = canEditThis || canCancelThis || canDeleteThis;
    const changeCheck = hasBillChangePerm
      ? canChangeEntry(
          { createdByUid: s.createdBy, createdByName: s.createdByName, createdAt: s.createdAt },
          realUserUid,
          permissions,
          role
        )
      : null;
    const billAllowed = changeCheck ? changeCheck.allowed : true;
    const items: SaleMenuItem[] = [];
    if (canEditThis && billAllowed)
      items.push({ label: '✎ Edit bill', tone: 'indigo', onClick: () => { setDetailId(null); handleOpenNewSale({ editingSale: s }); } });
    if (permissions.canCreateSalesReturn && s.status !== 'cancelled' && s.returnStatus !== 'fully_returned')
      items.push({ label: '↺ Return items', tone: 'amber', onClick: () => { setDetailId(null); setReturnFor(s); } });
    if (canCancelThis && billAllowed)
      items.push({ label: '⊗ Cancel bill', tone: 'rose', onClick: () => { setDetailId(null); setCancelFor(s); } });
    if (canDeleteThis && billAllowed)
      items.push({ label: '🗑 Delete bill', tone: 'rose', onClick: () => { setDetailId(null); setDeleteFor(s); } });
    let note = '';
    if (changeCheck && !changeCheck.allowed) note = formatLockReason(changeCheck.reason);
    else if (changeCheck && changeCheck.allowed && role !== 'admin' && changeCheck.timeLeftLabel)
      note = `Can change for ${changeCheck.timeLeftLabel} more`;
    return { items, note };
  };


  const hasMoreToShow =
    visibleCount < feedEntries.length || (statusFilter !== 'returns' && trade.hasMoreSales);

  const handleLoadMore = () => {
    const nextVisible = visibleCount + 50;
    setVisibleCount(nextVisible);
    if (nextVisible >= feedEntries.length && trade.hasMoreSales && statusFilter !== 'returns') {
      trade.loadMoreSales();
    }
  };

  const showMenuButton = permissions.canExportExcel;

  // Shared Modals & Sheets rendered across List Tabs, Customer Account page, and New Sale page
  const sharedModals = (
    <>
      {savedPrompt && (
        <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl">
            <div className="text-center">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-2xl text-emerald-600">✓</div>
              <div className="text-lg font-bold text-slate-900">Sale saved</div>
              <div className="mt-1 text-sm text-slate-500">
                {savedPrompt.customer?.name || 'Customer'} · {fmtMoney(savedPrompt.grandTotal)}
              </div>
            </div>
            <div className="mt-5 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setSavedPrompt(null);
                  handleOpenNewSale();
                }}
                className="w-full rounded-2xl bg-violet-600 py-3.5 text-base font-bold text-white active:scale-[0.98]"
              >
                + Add another sale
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

      {detail && (() => {
        const acct = allCustomers.find((c) => c.sales.some((x) => x.id === detail.id)) || null;
        const menu = billMenu(detail);
        const canReceive =
          permissions.canRecordPayments && detail.status !== 'cancelled' && moneyPosition(detail).balance > 0;
        return (
          <SaleDetailPage
            sale={detail}
            returns={salesReturns.filter((r) => r.saleId === detail.id)}
            billNo={saleBillNo(detail)}
            billDay={saleBillDay(detail)}
            showProfit={permissions.canViewFinances}
            customerDue={acct ? acct.balanceDue : null}
            onOpenKhata={acct ? () => { setDetailId(null); handleOpenCustomer(acct.key); } : undefined}
            onReceive={
              canReceive
                ? () => { setDetailId(null); handleOpenReceivePayments({ customerKey: acct ? acct.key : null }); }
                : undefined
            }
            pdf={
              <PdfButtons
                iconOnly
                build={() => saleInvoicePdf(detail)}
                fileName={saleInvoiceFileName(detail)}
                title={saleInvoiceTitle(detail)}
                onError={(m) => toast.show('PDF failed', m, true)}
              />
            }
            menuItems={menu.items}
            menuNote={menu.note}
            onClose={() => setDetailId(null)}
          />
        );
      })()}

      {returnDetail && (
        <ReturnDetailSheet
          r={returnDetail}
          sale={returnDetail.saleId ? sales.find((s) => s.id === returnDetail.saleId) : undefined}
          canEdit={permissions.canEditSalesReturn}
          canDelete={permissions.canDeleteSalesReturn}
          onClose={() => setReturnDetail(null)}
          onOpenParentSale={(saleId) => {
            setReturnDetail(null);
            setDetailId(saleId);
          }}
          onEdit={(ret) => {
            if (ret.freeReturn || !ret.saleId) {
              setReturnDetail(null);
              handleOpenFreeReturn({ editingReturn: ret });
              return;
            }
            const parent = sales.find((s) => s.id === ret.saleId);
            if (parent) {
              setReturnDetail(null);
              setEditReturnFor({ r: ret, sale: parent });
            }
          }}
          onDelete={(ret) => {
            setReturnDetail(null);
            setDeleteReturnFor(ret);
          }}
          onError={(m) => toast.show('PDF failed', m, true)}
        />
      )}

      {returnFor && (
        <SalesReturnSheet
          sale={returnFor}
          onClose={() => setReturnFor(null)}
          onSaved={() => {}}
        />
      )}

      <ConfirmDialog
        open={!!deleteFor}
        title={`Delete Sale ${deleteFor?.invoiceNumber || ''}?`}
        message="Permanently delete this invoice. Any remaining unreturned stock will be restored to inventory."
        confirmLabel="Delete Sale & Restore Stock"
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
          showActionToast('Saving…', `Deleting ${target.invoiceNumber}`, 'saving');
          trade
            .deleteSale(target.id, reason)
            .then(() => {
              showActionToast(`${target.invoiceNumber} deleted`, 'Allocated stock restored to inventory.', 'success');
            })
            .catch((e: any) => {
              showActionToast('Could not delete', e?.message || 'The sale could not be deleted.', 'error');
            });
        }}
      />

      <ConfirmDialog
        open={!!cancelFor}
        title={`Cancel ${cancelFor?.invoiceNumber || ''}?`}
        message="All items on this sale go back into stock and the sale is marked Cancelled. It stays in history and can't be undone."
        confirmLabel="Cancel Sale & Return Stock"
        withReason
        onCancel={() => setCancelFor(null)}
        onConfirm={async (reason) => {
          if (!cancelFor) return;
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('No internet connection — nothing was saved. Please try again.');
          }
          const target = cancelFor;
          setCancelFor(null);
          showActionToast('Saving…', `Cancelling ${target.invoiceNumber}`, 'saving');
          trade
            .cancelSale(target.id, reason)
            .then(() => {
              showActionToast(`${target.invoiceNumber} cancelled`, 'Stock returned.', 'success');
            })
            .catch((e: any) => {
              showActionToast('Could not cancel', e?.message || 'The sale could not be cancelled.', 'error');
            });
        }}
      />

      {editReturnFor && (
        <EditSalesReturnSheet
          r={editReturnFor.r}
          sale={editReturnFor.sale}
          onClose={() => setEditReturnFor(null)}
          onSaved={() => {
            setEditReturnFor(null);
          }}
        />
      )}

      <ConfirmDialog
        open={!!deleteReturnFor}
        title={`Delete Sales Return ${
          deleteReturnFor?.returnNo?.trim()
            ? `R ${deleteReturnFor.returnNo.trim()}`
            : deleteReturnFor?.returnNumber || ''
        }?`}
        message={`Permanently delete this credit note (${formatINR(deleteReturnFor?.total || 0)}). Any stock that was added back into inventory will be reversed out.`}
        confirmLabel="Delete Return & Adjust Stock"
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
            .deleteSalesReturn(target.id, reason)
            .then(() => {
              showActionToast(`${target.returnNumber} deleted`, 'Credit note cancelled and stock reversed.', 'success');
            })
            .catch((e: any) => {
              showActionToast('Could not delete return', e?.message || 'The sales return could not be deleted.', 'error');
            });
        }}
      />

      {toast.view}
    </>
  );

  // ============================================================================
  // FULL-PAGE NEW / EDIT SALE (Merged New Sale + Bill Photo + Edit Bill)
  // ============================================================================
  if (newSalePage) {
    return (
      <>
        <NewSalePage
          initialCustomer={newSalePage.initialCustomer}
          customerAccounts={allCustomers}
          startWithPhoto={newSalePage.startWithPhoto}
          editingSale={newSalePage.editingSale}
          backHandlerRef={newSaleBackRef}
          onCancel={handleCloseNewSale}
          onSaved={(savedSale) => {
            if (window.history.state?.view === 'new_sale') {
              window.history.replaceState(
                selectedCustomerKey ? { view: 'customer_account', customerKey: selectedCustomerKey } : null,
                ''
              );
            }
            setNewSalePage(null);
            if (newSalePage.editingSale) setDetailId(savedSale.id);
            else setSavedPrompt(savedSale);
          }}
        />
        {sharedModals}
      </>
    );
  }

  // ============================================================================
  // FULL-PAGE NEW / EDIT SALE RETURN (Unlinked return)
  // ============================================================================
  if (freeReturnPage) {
    return (
      <>
        <NewSalesReturnPage
          editingReturn={freeReturnPage.editingReturn}
          customerAccounts={allCustomers}
          backHandlerRef={freeReturnBackRef}
          onCancel={handleCloseFreeReturn}
          onSaved={() => {
            if (window.history.state?.view === 'new_sales_return') {
              window.history.replaceState(
                selectedCustomerKey ? { view: 'customer_account', customerKey: selectedCustomerKey } : null,
                ''
              );
            }
            setFreeReturnPage(null);
          }}
        />
        {sharedModals}
      </>
    );
  }

  // ============================================================================
  // FULL-PAGE BATTERY CHECK
  // ============================================================================
  if (batteryCheckOpen) {
    return (
      <>
        <BatteryCheckView
          customerAccounts={allCustomers}
          onBack={handleCloseBatteryCheck}
          backHandlerRef={batteryCheckBackRef}
        />
        {sharedModals}
      </>
    );
  }

  // ============================================================================
  // FULL-PAGE RECEIVE PAYMENTS (Many parties, one save)
  // ============================================================================
  if (receivePayOpen && permissions.canRecordPayments) {
    return (
      <>
        {receivePayOpen.customerKey ? (
          <CustomerReceivePaymentPage
            customerKey={receivePayOpen.customerKey}
            customerAccounts={allCustomers}
            onBack={handleCloseReceivePayments}
          />
        ) : (
          <ReceivePaymentsPage
            initialCustomerKey={null}
            customerAccounts={allCustomers}
            onBack={handleCloseReceivePayments}
          />
        )}
        {sharedModals}
      </>
    );
  }

  // ============================================================================
  // CUSTOMER ACCOUNT PAGE
  // ============================================================================
  if (selectedCustomerAccount) {
    return (
      <>
        <CustomerAccountPage
          account={selectedCustomerAccount}
          canRecordPayments={permissions.canRecordPayments}
          canCreateSales={permissions.canCreateSales}
          canEditPayments={permissions.canEditPayments}
          canDeletePayments={permissions.canDeletePayments}
          canEditCustomer={permissions.canEditSales}
          otherCustomerNames={allCustomers.filter((c) => c.key !== selectedCustomerAccount.key).map((c) => c.name)}
          otherCustomerPhones={allCustomers
            .filter((c) => c.key !== selectedCustomerAccount.key && c.phone)
            .map((c) => ({ name: c.name, phone: c.phone }))}
          onCustomerKeyChange={(k) => setSelectedCustomerKey(k)}
          onBack={handleCloseCustomer}
          onOpenInvoice={(saleId) => setDetailId(saleId)}
          onReceivePayment={() => handleOpenReceivePayments({ customerKey: selectedCustomerAccount.key })}
          onNewSaleForCustomer={(party) => handleOpenNewSale({ initialCustomer: party })}
          onError={(m) => toast.show('Statement PDF failed', m, true)}
        />
        {sharedModals}
      </>
    );
  }

  // ============================================================================
  // MAIN SALES VIEW (INVOICES TAB + CUSTOMERS TAB)
  // ============================================================================
  return (
    <div className="space-y-4 max-w-4xl mx-auto pb-24">
      {trade.tradeError && <ErrorBox message={trade.tradeError} />}

      {/* Top Row: Search + ⋮ Menu */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={activeTab === 'customers' ? 'Customer name or phone…' : 'Invoice, customer, phone…'}
            className="w-full pl-9 pr-8 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 text-slate-900 placeholder:text-slate-400"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        {showMenuButton && activeTab === 'invoices' && (
          <div className="relative shrink-0" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="Sales menu"
              className="p-2.5 rounded-xl bg-white border border-slate-300 text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition shadow-2xs cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 mt-1.5 w-48 bg-white rounded-xl shadow-lg border border-slate-200 py-1 z-30 animate-in fade-in zoom-in-95 duration-100">
                {permissions.canExportExcel && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      exportExcel();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <span>Export Excel</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ====================================================================
          INVOICES TAB (DAILY REGISTER)
      ==================================================================== */}
      {activeTab === 'invoices' && (
        <div className="space-y-3">
          {/* One row of filters: Status dropdown + Period dropdown */}
          <div className="grid grid-cols-2 gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              aria-label="Filter by status"
              className="w-full h-[38px] px-3 text-sm font-semibold bg-white border border-slate-300 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500"
            >
              <option value="all">Status: All</option>
              <option value="unpaid">Unpaid</option>
              <option value="part_paid">Part paid</option>
              <option value="paid">Paid</option>
              <option value="cancelled">Cancelled</option>
              <option value="returns">Returns</option>
            </select>

            <select
              value={periodFilter}
              onChange={(e) => setPeriodFilter(e.target.value as PeriodFilter)}
              aria-label="Filter by period"
              className="w-full h-[38px] px-3 text-sm font-semibold bg-white border border-slate-300 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500"
            >
              <option value="today">Today</option>
              <option value="7d">7 days</option>
              <option value="30d">30 days</option>
              <option value="this_month">This month</option>
              <option value="last_month">Last month</option>
              <option value="all">All time</option>
              <option value="custom">Custom</option>
            </select>
          </div>

          {/* Custom Date Range Picker when Custom is selected */}
          {periodFilter === 'custom' && (
            <div className="grid grid-cols-2 gap-2 bg-white p-2.5 rounded-xl border border-slate-200">
              <Field label="From">
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className={inputCls}
                />
              </Field>
              <Field label="To">
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className={inputCls}
                />
              </Field>
            </div>
          )}

          {/* Compact bill list: Bill · Party · Amount, grouped by day */}
          {dayGroups.length === 0 ? (
            <Empty
              text={
                statusFilter === 'returns'
                  ? 'No sales returns in this period.'
                  : sales.length === 0 && salesReturns.length === 0
                  ? 'No sales yet. Tap "＋" to create your first invoice.'
                  : 'No invoices match this filter.'
              }
            />
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
              {/* Column headings */}
              <div
                className="grid gap-2 items-center px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold tracking-wider text-slate-500"
                style={BILL_ROW_GRID}
              >
                <span>BILL</span>
                <span>PARTY</span>
                <span className="text-right">AMOUNT</span>
              </div>

              {dayGroups.map((grp) => {
                const countParts: string[] = [];
                if (grp.invoiceCount > 0) {
                  countParts.push(grp.invoiceCount + ' ' + (grp.invoiceCount === 1 ? 'bill' : 'bills'));
                }
                if (grp.returnCount > 0) {
                  countParts.push(grp.returnCount + ' ' + (grp.returnCount === 1 ? 'return' : 'returns'));
                }

                return (
                  <div key={grp.dayKey}>
                    {/* Day header: date · count on the left, total · due on the right (wraps instead of cutting off) */}
                    <div className="px-3.5 py-1.5 bg-indigo-50 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
                      <span className="font-bold text-indigo-800">
                        {grp.label} · {countParts.join(' · ') || '0 bills'}
                      </span>
                      <span className="tabular-nums text-slate-700">
                        <span className="font-bold">{fmtMoney(grp.total)}</span>
                        {grp.due > 0.009 && (
                          <span className="text-rose-700 font-semibold"> · due {fmtMoney(grp.due)}</span>
                        )}
                      </span>
                    </div>

                    {/* One line per bill */}
                    <div className="divide-y divide-slate-100">
                      {grp.entries.map((entry) => {
                        if (entry.type === 'return') {
                          const r = entry.data;
                          return (
                            <button
                              key={'ret-' + r.id}
                              type="button"
                              onClick={() => setReturnDetail(r)}
                              className="w-full text-left grid gap-2 items-center px-3.5 py-1.5 min-h-[44px] hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                              style={BILL_ROW_GRID}
                            >
                              <span className="text-[11px] font-bold text-purple-700 leading-tight break-all">
                                {r.returnNo?.trim() ? `R ${r.returnNo.trim()}` : 'Return'}
                              </span>
                              <span className="text-sm font-semibold text-slate-900 leading-snug" style={CLAMP_2_LINES}>
                                {r.customerName}
                              </span>
                              <span className="text-sm font-bold font-mono tabular-nums text-purple-700 text-right whitespace-nowrap">
                                −{fmtMoney(r.total)}
                              </span>
                            </button>
                          );
                        }

                        const s = entry.data;
                        const billNo = saleBillNo(s);
                        const cancelled = s.status === 'cancelled';
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => setDetailId(s.id)}
                            title={cancelled ? 'Cancelled' : undefined}
                            className="w-full text-left grid gap-2 items-center px-3.5 py-1.5 min-h-[44px] hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                            style={BILL_ROW_GRID}
                          >
                            <span
                              className={
                                'text-[13px] font-extrabold font-mono tabular-nums leading-tight break-all ' +
                                (billNo && !cancelled ? 'text-slate-800' : 'text-slate-400')
                              }
                            >
                              {billNo || '—'}
                            </span>
                            <span
                              className={'text-sm font-semibold leading-snug ' + (cancelled ? 'text-slate-400' : 'text-slate-900')}
                              style={CLAMP_2_LINES}
                            >
                              {s.customer.name}
                            </span>
                            <span
                              className={
                                'text-sm font-bold font-mono tabular-nums text-right whitespace-nowrap ' +
                                (cancelled ? 'text-slate-400 line-through' : 'text-slate-900')
                              }
                            >
                              {fmtMoney(s.grandTotal)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Load More (50 at a time) */}
          {hasMoreToShow && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={handleLoadMore}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer shadow-2xs"
              >
                Load more
              </button>
            </div>
          )}

          {/* Totals for the selected period */}
          <div className="bg-slate-900 text-white rounded-2xl p-3.5 shadow-sm">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Sales
                </div>
                <div className="text-xs sm:text-sm font-bold font-mono tabular-nums mt-0.5 truncate">
                  {fmtMoney(periodSummary.total)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {periodSummary.invoices} {periodSummary.invoices === 1 ? 'bill' : 'bills'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Collected
                </div>
                <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-emerald-400 mt-0.5 truncate">
                  {fmtMoney(periodSummary.collected)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Due
                </div>
                <div className="text-xs sm:text-sm font-bold font-mono tabular-nums text-rose-400 mt-0.5 truncate">
                  {fmtMoney(periodSummary.unpaid)}
                </div>
              </div>
            </div>
            {periodSummary.returns > 0.009 && (
              <div className="mt-2.5 pt-2 border-t border-slate-700 flex items-center justify-center gap-2 text-[11px] text-slate-400">
                <span className="font-semibold uppercase tracking-wider">Returns</span>
                <span className="font-mono tabular-nums font-bold text-purple-300">{fmtMoney(periodSummary.returns)}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ====================================================================
          CUSTOMERS TAB (KHATA)
      ==================================================================== */}
      {activeTab === 'customers' && (
        <div className="space-y-3">
          {/* Summary: Customers · To collect · Advance */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs grid grid-cols-3 divide-x divide-slate-200 overflow-hidden">
            <div className="px-2.5 sm:px-3.5 py-2.5 min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Customers</div>
              <div className="text-[clamp(13px,4vw,17px)] sm:text-[17px] font-bold tabular-nums text-slate-900 mt-0.5 leading-tight whitespace-nowrap">
                {trade.tradeFullyLoaded ? (
                  allCustomers.length
                ) : (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
                )}
              </div>
            </div>
            <div className="px-2.5 sm:px-3.5 py-2.5 min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">To collect</div>
              <div className="text-[clamp(13px,4vw,17px)] sm:text-[17px] font-bold tabular-nums text-[#BE123C] mt-0.5 leading-tight whitespace-nowrap">
                {trade.tradeFullyLoaded ? (
                  fmtMoney(totalToCollect)
                ) : (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
                )}
              </div>
            </div>
            <div className="px-2.5 sm:px-3.5 py-2.5 min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Advance</div>
              <div className="text-[clamp(13px,4vw,17px)] sm:text-[17px] font-bold tabular-nums text-emerald-700 mt-0.5 leading-tight whitespace-nowrap">
                {trade.tradeFullyLoaded ? (
                  fmtMoney(totalAdvanceHeld)
                ) : (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-400 my-0.5" aria-label="Loading" />
                )}
              </div>
            </div>
          </div>

          {/* Sort */}
          <div className="flex items-center justify-between gap-2">
            <select
              value={customerSort}
              onChange={(e) => {
                    const v = e.target.value as CustomerSort;
                    setCustomerSort(v);
                    try {
                      localStorage.setItem(CUSTOMER_SORT_KEY, v);
                    } catch {
                      // storage blocked: the sort still works for this visit
                    }
                  }}
              aria-label="Sort customers"
              className="h-[38px] px-3 text-sm font-semibold bg-white border border-slate-300 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500"
            >
              <option value="balance_due">Sort: Balance due</option>
              <option value="name">Sort: Name</option>
              <option value="total_bought">Sort: Total bought</option>
              <option value="last_sale">Sort: Last sale</option>
            </select>
          </div>

          {!trade.tradeFullyLoaded && filteredSortedCustomers.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 py-10 flex justify-center shadow-2xs">
              <Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Loading" />
            </div>
          ) : filteredSortedCustomers.length === 0 ? (
            <Empty
              text={
                allCustomers.length === 0
                  ? 'No customers yet. Create a sale invoice to start a customer khata.'
                  : 'No customers match your search.'
              }
            />
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100 overflow-hidden shadow-2xs">
              {filteredSortedCustomers.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => handleOpenCustomer(c.key)}
                  className="w-full text-left px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 active:bg-slate-100 transition cursor-pointer"
                >
                  <span className="min-w-0 flex-1 text-[15px] font-semibold text-slate-900 leading-snug line-clamp-2 [overflow-wrap:anywhere]">
                    {c.name}
                  </span>

                  {!trade.tradeFullyLoaded ? (
                    <Loader2 className="w-4 h-4 animate-spin text-slate-400 shrink-0" aria-label="Loading" />
                  ) : c.balanceDue > 0.009 ? (
                    <span className="text-[16px] font-bold text-[#BE123C] tabular-nums shrink-0 whitespace-nowrap">
                      {fmtMoney(c.balanceDue)}
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold shrink-0">
                      Settled
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Customers page: ＋ button → Add customer / Receive payment */}
      {activeTab === 'customers' && (permissions.canCreateSales || permissions.canRecordPayments) && (
        <>
          {fabMenuOpen && (
            <div
              onClick={() => setFabMenuOpen(false)}
              className="fixed inset-0 z-40 bg-slate-950/35 backdrop-blur-[1px]"
            />
          )}
          <div
            style={{ bottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
            className="fixed right-4 z-50 flex flex-col items-end gap-2.5"
          >
            {fabMenuOpen && (
              <div className="w-56 bg-white rounded-2xl shadow-2xl border border-slate-200 p-1.5 space-y-1">
                {permissions.canCreateSales && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      setAddCustomerOpen(true);
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-indigo-50 active:bg-indigo-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                      <UserPlus className="w-4 h-4" />
                    </span>
                    <span>Add customer</span>
                  </button>
                )}
                {permissions.canRecordPayments && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      handleOpenReceivePayments();
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-emerald-50 active:bg-emerald-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                      <Wallet className="w-4 h-4" />
                    </span>
                    <span>₹ Receive payment</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFabMenuOpen(false)}
                  className="w-full px-3 py-2 rounded-xl text-center text-xs font-bold text-slate-500 hover:bg-slate-100 flex items-center justify-center gap-1.5 border-t border-slate-100 mt-1 pt-2 transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Close</span>
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setFabMenuOpen((prev) => !prev)}
              aria-label={fabMenuOpen ? 'Close menu' : 'Customer actions'}
              className={`w-14 h-14 rounded-full text-white shadow-xl flex items-center justify-center cursor-pointer active:scale-95 transition ${
                fabMenuOpen ? 'bg-slate-800 hover:bg-slate-900' : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {fabMenuOpen ? <X className="w-6 h-6" /> : <Plus className="w-7 h-7" />}
            </button>
          </div>
        </>
      )}

      {addCustomerOpen && (
        <AddCustomerSheet
          existingNames={allCustomers.map((c) => c.name)}
          existingPhones={allCustomers.filter((c) => c.phone).map((c) => ({ name: c.name, phone: c.phone }))}
          onClose={() => setAddCustomerOpen(false)}
          onSave={async (details, openingDue) => {
            const created = await trade.createCustomer(details, openingDue);
            showActionToast('Customer added', created.name, 'success');
            setSearch('');
            setSelectedCustomerKey(getCustomerKey({ name: created.name, phone: created.phone }));
          }}
        />
      )}

      {/* Sales page: floating "+" Action Button & Menu */}
      {activeTab === 'invoices' && (permissions.canCreateSales || permissions.canRecordPayments || permissions.canCreateSalesReturn) && (
        <>
          {fabMenuOpen && (
            <div
              onClick={() => setFabMenuOpen(false)}
              className="fixed inset-0 z-40 bg-slate-950/35 backdrop-blur-[1px]"
            />
          )}
          <div
            style={{ bottom: 'calc(1.25rem + env(safe-area-inset-bottom))' }}
            className="fixed right-4 z-50 flex flex-col items-end gap-2.5"
          >
            {fabMenuOpen && (
              <div className="w-56 bg-white rounded-2xl shadow-2xl border border-slate-200 p-1.5 space-y-1">
                {permissions.canCreateSales && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      handleOpenNewSale();
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-purple-50 active:bg-purple-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-purple-100 text-purple-700 flex items-center justify-center shrink-0">
                      <Receipt className="w-4 h-4" />
                    </span>
                    <span>New sale</span>
                  </button>
                )}
                {permissions.canCreateSales && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      handleOpenNewSale({ startWithPhoto: true });
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-indigo-50 active:bg-indigo-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                      <Camera className="w-4 h-4" />
                    </span>
                    <span>Sale from bill photo</span>
                  </button>
                )}
                {permissions.canRecordPayments && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      handleOpenReceivePayments();
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-emerald-50 active:bg-emerald-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                      <Wallet className="w-4 h-4" />
                    </span>
                    <span>₹ Receive payment</span>
                  </button>
                )}
                {permissions.canCreateSalesReturn && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      handleOpenFreeReturn();
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-rose-50 active:bg-rose-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                      <Undo2 className="w-4 h-4" />
                    </span>
                    <span>Sale return</span>
                  </button>
                )}
                {permissions.canCreateSalesReturn && (
                  <button
                    type="button"
                    onClick={() => {
                      setFabMenuOpen(false);
                      handleOpenBatteryCheck();
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-left text-xs font-bold text-slate-800 hover:bg-amber-50 active:bg-amber-100 flex items-center gap-2.5 transition cursor-pointer"
                  >
                    <span className="w-7 h-7 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                      <BatteryCharging className="w-4 h-4" />
                    </span>
                    <span>Battery check</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFabMenuOpen(false)}
                  className="w-full px-3 py-2 rounded-xl text-center text-xs font-bold text-slate-500 hover:bg-slate-100 flex items-center justify-center gap-1.5 border-t border-slate-100 mt-1 pt-2 transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Close</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setFabMenuOpen((prev) => !prev)}
              aria-label={fabMenuOpen ? 'Close menu' : 'Sales actions'}
              className={`w-14 h-14 rounded-full text-white shadow-xl flex items-center justify-center cursor-pointer active:scale-95 transition ${
                fabMenuOpen ? 'bg-slate-800 hover:bg-slate-900' : 'bg-purple-600 hover:bg-purple-700'
              }`}
            >
              {fabMenuOpen ? <X className="w-6 h-6" /> : <Plus className="w-7 h-7" />}
            </button>
          </div>
        </>
      )}

      {sharedModals}
    </div>
  );
};

// Add customer sheet (Customers page). Same name is not allowed.
const AddCustomerSheet: React.FC<{
  existingNames: string[];
  existingPhones: { name: string; phone: string }[];
  onClose: () => void;
  onSave: (details: PartyInfo, openingDue: number) => Promise<void>;
}> = ({ existingNames, existingPhones, onClose, onSave }) => {
  const [name, setName] = useState('');
  const [oldDue, setOldDue] = useState('');
  const [obType, setObType] = useState<'cr' | 'db'>('cr');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [gstin, setGstin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clash = useMemo(() => {
    const nk = customerNameKey(name);
    if (!nk) return '';
    return existingNames.find((n) => customerNameKey(n) === nk) || '';
  }, [name, existingNames]);

  const phoneOwner = useMemo(() => {
    const pk = customerPhoneKey(phone);
    if (!pk) return '';
    return existingPhones.find((p) => customerPhoneKey(p.phone) === pk)?.name || '';
  }, [phone, existingPhones]);

  const submit = async () => {
    if (!name.trim()) {
      setError('Customer name is required.');
      return;
    }
    if (clash) {
      setError(`A customer named "${clash}" already exists.`);
      return;
    }
    if (phoneOwner) {
      setError(`This phone number belongs to "${phoneOwner}".`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const amt = Number(oldDue) || 0;
      if (amt < 0) {
        setError('Opening balance cannot be negative.');
        setBusy(false);
        return;
      }
      const due = obType === 'db' ? amt : -amt;
      await onSave({ name: name.trim(), phone: phone.trim(), address: address.trim(), gstin: gstin.trim() }, due);
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not add customer.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      tone="indigo"
      icon={UserPlus}
      title="Add customer"
      footer={
        <PrimaryButton tone="indigo" busy={busy} disabled={Boolean(clash || phoneOwner)} onClick={submit}>
          Add customer
        </PrimaryButton>
      }
    >
      <Field label="Name *">
        <input
          className={inputCls}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          placeholder="Customer name"
          autoFocus
        />
      </Field>
      {clash && (
        <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          "{clash}" already exists. Use a different name.
        </div>
      )}
      <Field label="Phone">
        <input className={inputCls} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" />
      </Field>
      {phoneOwner && (
        <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
          This phone number belongs to "{phoneOwner}".
        </div>
      )}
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

const Empty: React.FC<{ text: string }> = ({ text }) => (
  <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
    {text}
  </div>
);

// ---------------------------------------------------------------------------
// Return Detail Sheet (when tapping a Return row in Invoices tab)
// ---------------------------------------------------------------------------
const ReturnDetailSheet: React.FC<{
  r: SalesReturn;
  sale?: Sale;
  canEdit?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onOpenParentSale: (saleId: string) => void;
  onEdit: (r: SalesReturn) => void;
  onDelete: (r: SalesReturn) => void;
  onError: (m: string) => void;
}> = ({ r, sale, canEdit, canDelete, onClose, onOpenParentSale, onEdit, onDelete, onError }) => {
  const isFree = Boolean(r.freeReturn || !r.invoiceNumber);
  const retNo = (r.returnNo || '').trim();
  const title = retNo ? `R ${retNo} · Sales Return` : `${r.returnNumber} · Sales Return`;
  const subtitle = isFree ? r.customerName : `${r.customerName} · Against ${r.invoiceNumber}`;

  return (
    <Sheet
      open
      onClose={onClose}
      tone="amber"
      icon={Undo2}
      title={title}
      subtitle={subtitle}
    >
      <div className="flex gap-1.5 flex-wrap">
        <Chip tone={r.condition === 'good' ? 'emerald' : 'rose'}>
          {r.condition === 'good' ? 'Back to stock' : 'Damaged'}
        </Chip>
        {retNo && <Chip tone="amber">Return no. {retNo}</Chip>}
        {!isFree && <Chip tone="slate">Against {r.invoiceNumber}</Chip>}
      </div>

      <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
        {r.lines.map((l) => (
          <div key={l.itemId} className="p-3 text-xs flex justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-slate-800 truncate">{l.itemName}</div>
              <div className="text-slate-500">
                {l.quantity} {l.unit} × {formatINR(l.rate)}
              </div>
            </div>
            <div className="font-bold text-slate-900 shrink-0">{formatINR(l.amount)}</div>
          </div>
        ))}
      </div>

      <Totals rows={[{ label: 'Credit note total', value: formatINR(r.total), bold: true }]} />

      <div className="text-xs text-slate-500 space-y-1">
        <div>
          Reason: <b className="text-slate-800">{r.reason}</b> · {fmtDate(r.date || r.createdAt)} · by{' '}
          {r.createdByName || '—'}
        </div>
        {r.notes && (
          <div>
            Notes: <span className="text-slate-800">{r.notes}</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2 pt-1">
        <PdfButtons
          build={() => salesReturnPdf(r, sale)}
          fileName={salesReturnFileName(r)}
          title={salesReturnTitle(r)}
          onError={onError}
        />
        {sale && !isFree && (
          <SmallButton icon={Eye} onClick={() => onOpenParentSale(sale.id)}>
            View {sale.invoiceNumber}
          </SmallButton>
        )}
        {canEdit && (sale || isFree) && (
          <SmallButton tone="indigo" icon={Pencil} onClick={() => onEdit(r)}>
            Edit
          </SmallButton>
        )}
        {canDelete && (
          <SmallButton tone="rose" icon={Trash2} onClick={() => onDelete(r)}>
            Delete
          </SmallButton>
        )}
      </div>
    </Sheet>
  );
};


// ---------------------------------------------------------------------------
// Sale details
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Sale bill — full page (design C)
// ---------------------------------------------------------------------------
type SaleMenuItem = { label: string; tone: 'indigo' | 'amber' | 'rose'; onClick: () => void };

const SaleDetailPage: React.FC<{
  sale: Sale;
  returns: SalesReturn[];
  billNo: string;
  billDay: string;
  showProfit: boolean;
  customerDue: number | null;
  onOpenKhata?: () => void;
  onReceive?: () => void;
  pdf: React.ReactNode;
  menuItems: SaleMenuItem[];
  menuNote: string;
  onClose: () => void;
}> = ({ sale, returns, billNo, billDay, showProfit, customerDue, onOpenKhata, onReceive, pdf, menuItems, menuNote, onClose }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const pos = moneyPosition(sale);
  const cancelled = sale.status === 'cancelled';
  const cost = sale.lines.reduce((a, l) => a + (l.costPrice || 0) * l.quantity, 0);
  const costMissing = sale.lines.some((l) => l.rate !== 0 && !(l.costPrice > 0));
  const profit = round2(sale.subtotal - cost);
  const payments = [
    ...(sale.payments || []).map((p) => ({ ...p, refund: false })),
    ...(sale.refunds || []).map((p) => ({ ...p, refund: true })),
  ];
  const toneCls: Record<SaleMenuItem['tone'], string> = {
    indigo: 'text-indigo-700',
    amber: 'text-amber-700',
    rose: 'text-rose-600',
  };
  // Layout C (owner picked it on 5 Dec 2026): status strip, detail rows, item table, history.
  // The app's own number (INV-...) is not shown here; search still finds it.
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
    ? `${formatINR(-pos.balance)} to refund`
    : `${formatINR(pos.netPaid)} received`;
  const plainMoney = (n: number) => formatINR(n).replace('₹', '');
  // "02 Dec 2026" (the bill date typed on the sale, else the day it was entered)
  const billDateLabel = new Date(`${billDay || toLocalDayKey(sale.createdAt)}T12:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const vehicle = [sale.vehicleNumber, sale.trackingNumber].filter(Boolean).join(' · ') || '—';
  const ITEM_GRID = 'grid grid-cols-[minmax(0,1fr)_40px_72px_84px] gap-x-1.5';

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
        {(menuItems.length > 0 || menuNote) && (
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
                  {menuNote && <div className="px-3.5 py-2 text-[11px] text-slate-400">{menuNote}</div>}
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
          {cancelled ? 'Cancelled' : PAY[pos.status].label}
          {sale.returnStatus && sale.returnStatus !== 'none' && (
            <span className="font-semibold">· {sale.returnStatus === 'fully_returned' ? 'Returned' : 'Partly returned'}</span>
          )}
        </span>
        {stripRight && (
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
              <span className="text-slate-500 shrink-0">Customer</span>
              <div className="text-right min-w-0">
                {onOpenKhata ? (
                  <button type="button" onClick={onOpenKhata} className="font-bold text-indigo-700 text-right break-words">
                    {sale.customer.name} ›
                  </button>
                ) : (
                  <div className="font-bold text-slate-900 break-words">{sale.customer.name}</div>
                )}
                {sale.customer.phone && <div className="text-xs text-slate-500">{sale.customer.phone}</div>}
                {customerDue !== null && customerDue > 0 && (
                  <div className="text-xs font-semibold text-rose-700">owes {formatINR(customerDue)} in total</div>
                )}
              </div>
            </div>
            <div className="flex justify-between gap-3 py-2.5">
              <span className="text-slate-500 shrink-0">Vehicle / LR</span>
              <span className="font-semibold text-slate-900 text-right min-w-0 break-words">{vehicle}</span>
            </div>
          </div>

          {/* Items and money */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className={`${ITEM_GRID} px-4 py-2 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500`}>
              <span>Item</span>
              <span className="text-right">Qty</span>
              <span className="text-right">Rate</span>
              <span className="text-right">Amount</span>
            </div>
            {sale.lines.map((l) => {
              const returned = (sale.returnedQty || {})[l.itemId];
              return (
                <div key={l.itemId} className={`${ITEM_GRID} px-4 py-2.5 border-b border-slate-100 items-baseline text-xs`}>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 text-[13px] break-words">
                      {l.itemName}
                      {l.rate === 0 && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold align-middle">FREE</span>
                      )}
                    </div>
                    {(l.discountPct || returned) ? (
                      <div className="text-[11px] text-slate-500">
                        {l.discountPct ? `− ${l.discountPct}% disc` : ''}
                        {returned ? (
                          <span className="text-amber-700">{l.discountPct ? ' · ' : ''}returned {returned}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <span className="text-right font-mono">{l.quantity}</span>
                  <span className="text-right font-mono">{l.rate === 0 ? 'FREE' : plainMoney(l.rate)}</span>
                  <span className="text-right font-mono font-bold text-slate-900">{l.rate === 0 ? 'FREE' : plainMoney(l.amount)}</span>
                </div>
              );
            })}
            <div className="px-4 py-2.5 text-sm space-y-1.5">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Total</span>
                <span className="font-mono font-bold text-slate-900">{formatINR(sale.grandTotal)}</span>
              </div>
              {sale.returnsTotal ? (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Returns</span>
                  <span className="font-mono font-bold text-amber-700">− {formatINR(sale.returnsTotal)}</span>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Received</span>
                <span className="font-mono font-bold text-emerald-700">{formatINR(pos.netPaid)}</span>
              </div>
              {showProfit && (
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Profit</span>
                  {costMissing ? (
                    <span className="text-amber-700 font-bold">Cost price not set</span>
                  ) : (
                    <span className="font-mono font-bold text-slate-900">
                      {formatINR(profit)} ({sale.subtotal ? round2((profit / sale.subtotal) * 100) : 0}%)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* History */}
          <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 text-[13px]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">History</div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <span className="text-indigo-600">●</span>
                <span className="text-slate-700">
                  Made by <b>{sale.createdByName || '—'}</b> · {fmtDateTime(sale.createdAt)}
                </span>
              </div>
              {payments.map((p) => (
                <div key={p.id} className="flex gap-2">
                  <span className={p.refund ? 'text-amber-500' : 'text-emerald-600'}>●</span>
                  <span className="text-slate-700 flex-1">
                    {p.refund ? 'Refund' : 'Received'} · {fmtDate(p.date)} · {p.mode.toUpperCase()}
                    {p.note ? ` · ${p.note}` : ''}
                  </span>
                  <b className={`font-mono ${p.refund ? 'text-amber-600' : 'text-emerald-700'}`}>
                    {p.refund ? '−' : '+'}
                    {formatINR(p.amount)}
                  </b>
                </div>
              ))}
              {returns.map((r) => (
                <div key={r.id} className="flex gap-2">
                  <span className="text-amber-500">●</span>
                  <span className="text-slate-700 flex-1 min-w-0 truncate">
                    Return {r.returnNumber} · {r.lines.map((l) => `${l.itemName} × ${l.quantity}`).join(', ')}
                  </span>
                  <b className="font-mono text-amber-700">{formatINR(r.total)}</b>
                </div>
              ))}
              {cancelled && (
                <div className="flex gap-2">
                  <span className="text-slate-400">●</span>
                  <span className="text-slate-600">Cancelled{sale.cancelReason ? `: ${sale.cancelReason}` : ''}</span>
                </div>
              )}
              {payments.length === 0 && !cancelled && (
                <div className="flex gap-2 text-slate-500">
                  <span>○</span>
                  <span>No payments yet</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom: receive payment */}
      {onReceive && (
        <div className="bg-white border-t border-slate-200 px-3 pt-2.5 pb-3 shrink-0">
          <div className="max-w-xl mx-auto">
            <button
              type="button"
              onClick={onReceive}
              className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-extrabold"
            >
              ₹ Receive payment
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

const SaleDetailSheet: React.FC<{
  sale: Sale;
  returns: SalesReturn[];
  actions: React.ReactNode;
  showProfit: boolean;
  onClose: () => void;
  onError: (m: string) => void;
}> = ({ sale, returns, actions, showProfit, onClose }) => {
  const pos = moneyPosition(sale);
  const cost = sale.lines.reduce((a, l) => a + (l.costPrice || 0) * l.quantity, 0);
  const profit = round2(sale.subtotal - cost);
  return (
    <Sheet
      open
      onClose={onClose}
      tone="emerald"
      icon={ShoppingCart}
      title={sale.status === 'cancelled' ? `${sale.invoiceNumber} · Cancelled` : sale.invoiceNumber}
      subtitle={`${sale.customer.name}${sale.customer.phone ? ` · ${sale.customer.phone}` : ''}`}
      wide
    >
      <div className="flex gap-1.5 flex-wrap">
        {sale.status === 'cancelled' ? (
          <Chip tone="slate">Cancelled</Chip>
        ) : (
          <Chip tone={PAY[pos.status].tone}>{PAY[pos.status].label}</Chip>
        )}
        {sale.returnStatus && sale.returnStatus !== 'none' && (
          <Chip tone="amber">
            {sale.returnStatus === 'fully_returned' ? 'Returned' : 'Partly returned'}
          </Chip>
        )}
      </div>
      <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
        {sale.lines.map((l) => (
          <div key={l.itemId} className="p-3 text-xs flex justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-slate-800 flex items-center gap-1.5 min-w-0">
                <span className="truncate">{l.itemName}</span>
                {l.rate === 0 && (
                  <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold uppercase tracking-wide">
                    FREE
                  </span>
                )}
              </div>
              <div className="text-slate-500">
                {l.quantity} {l.unit} × {l.rate === 0 ? 'FREE' : formatINR(l.rate)}
                {l.discountPct ? ` − ${l.discountPct}%` : ''}
                {(sale.returnedQty || {})[l.itemId] ? (
                  <span className="text-amber-600">
                    {' '}
                    · returned {(sale.returnedQty || {})[l.itemId]}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="font-bold text-slate-900 shrink-0">
              {l.rate === 0 ? 'FREE' : formatINR(l.amount)}
            </div>
          </div>
        ))}
      </div>
      <Totals
        rows={[
          { label: 'Subtotal', value: formatINR(sale.subtotal) },
          { label: 'Invoice total', value: formatINR(sale.grandTotal), bold: true },
          ...(sale.returnsTotal
            ? [{ label: 'Returns (credit notes)', value: `− ${formatINR(sale.returnsTotal)}` }]
            : []),
          { label: 'Paid', value: formatINR(pos.netPaid) },
          {
            label: pos.balance < 0 ? 'Refund due' : 'Balance due',
            value: formatINR(Math.abs(pos.balance)),
            bold: true,
          },
          ...(showProfit
            ? [
                {
                  label: 'Profit (before returns)',
                  value: `${formatINR(profit)} (${sale.subtotal ? round2((profit / sale.subtotal) * 100) : 0}%)`,
                },
              ]
            : []),
        ]}
      />
      {(sale.payments || []).length + (sale.refunds || []).length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Payments</div>
          {[
            ...(sale.payments || []).map((p) => ({ ...p, refund: false })),
            ...(sale.refunds || []).map((p) => ({ ...p, refund: true })),
          ].map((p) => (
            <div key={p.id} className="flex justify-between text-xs bg-slate-50 rounded-lg px-3 py-2">
              <span className="text-slate-600">
                {fmtDate(p.date)} · {p.mode.toUpperCase()}
                {p.note ? ` · ${p.note}` : ''}
                {p.refund ? ' · refund' : ''}
              </span>
              <b className={p.refund ? 'text-amber-600' : 'text-emerald-700'}>
                {p.refund ? '−' : '+'}
                {formatINR(p.amount)}
              </b>
            </div>
          ))}
        </div>
      )}
      {returns.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Returns</div>
          {returns.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between gap-2 text-xs bg-amber-50 border border-amber-100 rounded-lg px-3 py-2"
            >
              <span className="text-slate-700 min-w-0 truncate">
                <b>{r.returnNumber}</b> · {r.lines.map((l) => `${l.itemName} × ${l.quantity}`).join(', ')}
              </span>
              <b className="text-amber-700 shrink-0">{formatINR(r.total)}</b>
            </div>
          ))}
        </div>
      )}
      <div className="text-[11px] text-slate-400">
        Created by {sale.createdByName || '—'} · {fmtDateTime(sale.createdAt)}
        {sale.vehicleNumber ? ` · Vehicle ${sale.vehicleNumber}` : ''}
        {sale.trackingNumber ? ` · LR ${sale.trackingNumber}` : ''}
        {sale.cancelReason ? ` · Cancelled: ${sale.cancelReason}` : ''}
      </div>
      {actions}
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Sales return
// ---------------------------------------------------------------------------
const REASONS = ['Damaged in transit', 'Wrong item', 'Customer rejected', 'Quality issue', 'Other'];

const SalesReturnSheet: React.FC<{
  sale: Sale;
  onClose: () => void;
  onSaved: (r: SalesReturn) => void;
}> = ({ sale, onClose }) => {
  const { items, showActionToast } = useInventory();
  const { createSalesReturn } = useTrade();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState(REASONS[0]);
  const [condition, setCondition] = useState<SalesReturnCondition>('good');
  const [date, setDate] = useState(todayISODate());
  const [returnNo, setReturnNo] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = sale.lines.map((l) => {
    const already = (sale.returnedQty || {})[l.itemId] || 0;
    const left = round2(l.quantity - already);
    const n = Number(qty[l.itemId]) || 0;
    const calc = calcLine({
      quantity: n,
      rate: l.rate,
      discountPct: l.discountPct,
      gstPct: l.gstPct,
    });
    return { l, already, left, n, over: n > left + 1e-9, ...calc };
  });
  const totals = sumLines(lines);
  const anyOver = lines.some((x) => x.over);
  const pos = moneyPosition(sale);
  const newBalance = round2(pos.balance - totals.grandTotal);

  const submit = async () => {
    setError(null);
    if (anyOver) return setError('A return quantity is more than what can still be returned.');
    const input = lines.filter((x) => x.n > 0).map((x) => ({ itemId: x.l.itemId, quantity: x.n }));
    if (!input.length) return setError('Enter a return quantity for at least one item.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    setBusy(false);
    showActionToast('Saving…', `Return for ${sale.invoiceNumber}`, 'saving');
    onClose();
    createSalesReturn(sale.id, { lines: input, reason, condition, date, notes, returnNo })
      .then((r) => {
        showActionToast(`Return ${r.returnNumber} saved`, `Credit note ${formatINR(r.total)}`, 'success');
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
      title={`Sales Return · ${sale.invoiceNumber}`}
      subtitle={sale.customer.name}
      footer={
        <PrimaryButton tone="amber" busy={busy} disabled={anyOver} onClick={submit}>
          Save Return & Credit Note
        </PrimaryButton>
      }
    >
      {lines.map(({ l, already, left, over, n }) => (
        <div
          key={l.itemId}
          className={`rounded-xl border p-3 ${
            over ? 'border-rose-300 bg-rose-50/50' : 'border-slate-200'
          }`}
        >
          <div className="text-sm font-bold text-slate-800 mb-2">{l.itemName}</div>
          <div className="grid grid-cols-3 gap-2 text-[11px] items-end">
            <div>
              <div className="text-slate-400 font-semibold">Sold</div>
              <div className="font-bold text-slate-800 mt-1">
                {l.quantity} {l.unit}
              </div>
            </div>
            <div>
              <div className="text-slate-400 font-semibold">Already returned</div>
              <div className="font-bold text-slate-800 mt-1">
                {already} {l.unit}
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
          {over && (
            <div className="text-[11px] text-rose-600 font-semibold mt-1.5">
              Only {left} {l.unit} can still be returned
            </div>
          )}
          {!over && n > 0 && condition === 'good' && (
            <div className="text-[11px] text-slate-500 mt-1.5">
              Stock goes {getItemQuantity(items.find((i) => i.id === l.itemId) || ({ quantity: 0 } as any))}{' '}
              →{' '}
              {round2(
                getItemQuantity(items.find((i) => i.id === l.itemId) || ({ quantity: 0 } as any)) + n
              )}{' '}
              {l.unit}
            </div>
          )}
        </div>
      ))}
      <Field label="Reason">
        <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
          {REASONS.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Return no.">
          <input
            className={inputCls}
            value={returnNo}
            onChange={(e) => setReturnNo(e.target.value)}
            placeholder="Optional"
          />
        </Field>
        <Field label="Date">
          <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Condition">
        <div className="grid grid-cols-2 gap-2 text-xs font-bold">
          <button
            type="button"
            onClick={() => setCondition('good')}
            className={`px-3 py-2.5 rounded-xl border-2 cursor-pointer text-left ${
              condition === 'good'
                ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 text-slate-500'
            }`}
          >
            Good – back to stock
          </button>
          <button
            type="button"
            onClick={() => setCondition('damaged')}
            className={`px-3 py-2.5 rounded-xl border-2 cursor-pointer text-left ${
              condition === 'damaged'
                ? 'border-rose-400 bg-rose-50 text-rose-800'
                : 'border-slate-200 text-slate-500'
            }`}
          >
            Damaged – don't add to stock
          </button>
        </div>
      </Field>
      <Field label="Notes">
        <input
          className={inputCls}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional"
        />
      </Field>
      <Totals
        rows={[
          { label: 'Subtotal', value: formatINR(totals.subtotal) },
          { label: 'Credit note', value: formatINR(totals.grandTotal), bold: true },
        ]}
      />
      {totals.grandTotal > 0 && (
        <InfoBox>
          {newBalance >= 0 ? (
            <>
              Balance due goes <b>{formatINR(Math.max(0, pos.balance))}</b> → <b>{formatINR(newBalance)}</b>.
            </>
          ) : (
            <>
              <AlertTriangle className="inline w-3.5 h-3.5 mr-1 text-amber-600" />
              The customer has paid more than the new total, so{' '}
              <b>{formatINR(-newBalance)} refund is due</b>.
            </>
          )}
        </InfoBox>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};

// ---------------------------------------------------------------------------
// Edit Sales Return Sheet
// ---------------------------------------------------------------------------
const EditSalesReturnSheet: React.FC<{
  r: SalesReturn;
  sale: Sale;
  onClose: () => void;
  onSaved: (r: SalesReturn) => void;
}> = ({ r, sale, onClose }) => {
  const { showActionToast } = useInventory();
  const { editSalesReturn } = useTrade();
  const [qty, setQty] = useState<Record<string, string>>(() =>
    r.lines.reduce((acc, l) => ({ ...acc, [l.itemId]: String(l.quantity) }), {})
  );
  const [reason, setReason] = useState(r.reason || REASONS[0]);
  const [condition, setCondition] = useState<SalesReturnCondition>(r.condition || 'good');
  const [date, setDate] = useState(r.date || todayISODate());
  const [notes, setNotes] = useState(r.notes || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lines = sale.lines.map((l) => {
    const thisReturnPrev = r.lines.find((x) => x.itemId === l.itemId)?.quantity || 0;
    const otherReturns = Math.max(
      0,
      round2((sale.returnedQty || {})[l.itemId] || 0) - thisReturnPrev
    );
    const maxAllowed = round2(l.quantity - otherReturns);
    const n = Number(qty[l.itemId]) || 0;
    const calc = calcLine({
      quantity: n,
      rate: l.rate,
      discountPct: l.discountPct,
      gstPct: l.gstPct,
    });
    return {
      l,
      otherReturns,
      thisReturnPrev,
      maxAllowed,
      n,
      over: n > maxAllowed + 1e-9,
      ...calc,
    };
  });

  const totals = sumLines(lines);
  const anyOver = lines.some((x) => x.over);
  const pos = moneyPosition(sale);
  const newBalance = round2(pos.balance + (r.total || 0) - totals.grandTotal);

  const submit = async () => {
    setError(null);
    if (anyOver) return setError('A return quantity is more than what can still be returned.');
    const input = lines.filter((x) => x.n > 0).map((x) => ({ itemId: x.l.itemId, quantity: x.n }));
    if (!input.length) return setError('Enter a return quantity for at least one item.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return setError('No internet connection — nothing was saved. Please try again.');
    }
    setBusy(false);
    showActionToast('Saving…', `Updating ${r.returnNumber}`, 'saving');
    onClose();
    editSalesReturn(r.id, {
      lines: input,
      reason,
      condition,
      date,
      notes,
    })
      .then((updated) => {
        showActionToast(`Return ${updated.returnNumber} updated`, `Credit note ${formatINR(updated.total)}.`, 'success');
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
      title={`Edit Sales Return · ${r.returnNumber}`}
      subtitle={`${sale.invoiceNumber} · ${sale.customer.name}`}
      footer={
        <PrimaryButton tone="amber" busy={busy} disabled={anyOver} onClick={submit}>
          Update Return & Stock
        </PrimaryButton>
      }
    >
      {lines.map(({ l, otherReturns, thisReturnPrev, maxAllowed, over, n }) => (
        <div
          key={l.itemId}
          className={`rounded-xl border p-3 ${
            over ? 'border-rose-300 bg-rose-50/50' : 'border-slate-200'
          }`}
        >
          <div className="text-sm font-bold text-slate-800 mb-2">{l.itemName}</div>
          <div className="grid grid-cols-3 gap-2 text-[11px] items-end">
            <div>
              <div className="text-slate-400 font-semibold">Sold</div>
              <div className="font-bold text-slate-800 mt-1">
                {l.quantity} {l.unit}
              </div>
            </div>
            <div>
              <div className="text-slate-400 font-semibold">Other returns</div>
              <div className="font-bold text-slate-800 mt-1">
                {otherReturns} {l.unit}
              </div>
            </div>
            <Field label="Return qty">
              <input
                className={`${qtyInputCls} ${over ? 'border-rose-400' : 'border-amber-300 bg-amber-50'} font-bold`}
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                disabled={maxAllowed <= 0}
                placeholder={maxAllowed <= 0 ? '—' : '0'}
                value={qty[l.itemId] ?? ''}
                onChange={(e) => setQty((q) => ({ ...q, [l.itemId]: e.target.value }))}
              />
            </Field>
          </div>
          {over && (
            <div className="text-[11px] text-rose-600 font-semibold mt-1.5">
              Max returnable is {maxAllowed} {l.unit}
            </div>
          )}
          {!over && (
            <div className="text-[11px] text-slate-500 mt-1.5">
              Previous in this return: {thisReturnPrev} {l.unit} → Now: <b>{n} {l.unit}</b>{' '}
              {condition === 'good' ? '(stock adjusted)' : '(damaged, no stock)'}
            </div>
          )}
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Reason">
          <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map((res) => (
              <option key={res}>{res}</option>
            ))}
          </select>
        </Field>
        <Field label="Date">
          <input className={inputCls} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <Field label="Condition">
        <div className="grid grid-cols-2 gap-2 text-xs font-bold">
          <button
            type="button"
            onClick={() => setCondition('good')}
            className={`px-3 py-2.5 rounded-xl border-2 cursor-pointer text-left ${
              condition === 'good'
                ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 text-slate-500'
            }`}
          >
            Good – back to stock
          </button>
          <button
            type="button"
            onClick={() => setCondition('damaged')}
            className={`px-3 py-2.5 rounded-xl border-2 cursor-pointer text-left ${
              condition === 'damaged'
                ? 'border-rose-400 bg-rose-50 text-rose-800'
                : 'border-slate-200 text-slate-500'
            }`}
          >
            Damaged – don't add to stock
          </button>
        </div>
      </Field>
      <Field label="Notes">
        <input
          className={inputCls}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional"
        />
      </Field>
      <Totals
        rows={[
          { label: 'Subtotal', value: formatINR(totals.subtotal) },
          { label: 'Credit note', value: formatINR(totals.grandTotal), bold: true },
        ]}
      />
      {totals.grandTotal > 0 && (
        <InfoBox>
          {newBalance >= 0 ? (
            <>
              Adjusted balance due: <b>{formatINR(newBalance)}</b>.
            </>
          ) : (
            <>
              <AlertTriangle className="inline w-3.5 h-3.5 mr-1 text-amber-600" />
              Adjusted balance: <b>{formatINR(-newBalance)} refund due to customer</b>.
            </>
          )}
        </InfoBox>
      )}
      <ErrorBox message={error} />
    </Sheet>
  );
};


// Sales list rows: Bill no. · Party · Amount
const BILL_ROW_GRID: React.CSSProperties = { gridTemplateColumns: '52px minmax(0, 1fr) auto' };
// Long party names wrap onto 2 lines, then end with "…"
const CLAMP_2_LINES: React.CSSProperties = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
};

// Customer's own bill number, typed in the "Memo / Bill No" box on a sale (stored in notes).
function saleBillNo(s: { notes?: string | null }): string {
  const parts = String(s.notes || '').split(' • ');
  for (const p of parts) {
    const x = p.trim();
    if (x.startsWith('Memo / Bill No:')) return x.slice('Memo / Bill No:'.length).trim();
  }
  return '';
}

// Bill date typed on the sale ("Bill Date: YYYY-MM-DD" in notes), or '' if none.
function saleBillDay(s: { notes?: string | null }): string {
  for (const p of String(s.notes || '').split(' • ')) {
    const x = p.trim();
    if (x.startsWith('Bill Date:')) {
      const d = x.slice('Bill Date:'.length).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    }
  }
  return '';
}

// Day a sale belongs to in the list: its bill date, else the day it was entered.
function saleDayKey(s: { notes?: string | null; createdAt: string }): string {
  const bd = saleBillDay(s);
  return bd ? toLocalDayKey(`${bd}T12:00:00`) : toLocalDayKey(s.createdAt);
}
